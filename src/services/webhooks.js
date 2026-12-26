import { transaction } from '../db.js';
import { commitReservations, releaseReservations } from './inventory.js';

function normalizeStatus(rawStatus, rawType) {
  const text = String(rawStatus ?? '').trim().toLowerCase();
  const type = String(rawType ?? '').toLowerCase();

  if (['paid', 'success', 'successful', 'settled', 'captured', 'completed', '1'].includes(text)) return 'paid';
  if (['refunded', 'refund', 'refund_pending'].includes(text)) return 'refunded';
  if (['failed', 'failure', 'fail', 'declined', 'unsuccessful', 'expired', 'invalid', 'cancelled', '3'].includes(text)) {
    return 'failed';
  }
  if (['pending', 'processing', 'unpaid', 'initiated', '2', '0', ''].includes(text)) return 'pending';

  if (type.includes('refund')) return 'refunded';
  if (type.includes('fail')) return 'failed';
  if (type.includes('success')) return 'paid';
  return 'pending';
}

export function normalizePaymentEvent(payload) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const data = body.data && typeof body.data === 'object' ? body.data : body;
  const rawStatus = data.status ?? body.status ?? data.paymentStatus ?? body.paymentStatus ?? data.state ?? body.state ?? data.result ?? body.result;
  const rawType = body.type || body.event_type || body.eventType || null;

  const orderCode =
    data.orderCode ||
    body.orderCode ||
    data.order_code ||
    body.order_code ||
    data.orderReference ||
    body.orderReference ||
    data.reference_1 ||
    body.reference_1 ||
    data.reference ||
    body.reference ||
    data.orderId ||
    body.orderId ||
    data.order_id ||
    body.order_id;

  const transactionId =
    data.transactionId ||
    body.transactionId ||
    data.transaction_id ||
    body.transaction_id ||
    data.billId ||
    body.billId ||
    data.bill_id ||
    body.bill_id ||
    data.id ||
    body.id;

  return {
    status: normalizeStatus(rawStatus, rawType),
    orderCode: orderCode ? String(orderCode) : null,
    transactionId: transactionId ? String(transactionId) : null,
    type: rawType,
    rawStatus: rawStatus ?? null,
    amount: data.amount ?? body.amount ?? null
  };
}

async function findOrderId(client, event) {
  if (event.orderCode) {
    const byCode = await client.query(
      `SELECT id FROM orders WHERE order_code = $1 LIMIT 1`,
      [event.orderCode]
    );
    if (byCode.rows.length > 0) return byCode.rows[0].id;

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.orderCode)) {
      const byId = await client.query('SELECT id FROM orders WHERE id = $1 LIMIT 1', [event.orderCode]);
      if (byId.rows.length > 0) return byId.rows[0].id;
    }
  }
  if (event.transactionId) {
    const byReference = await client.query(
      `SELECT id FROM orders WHERE payment_reference = $1 LIMIT 1`,
      [event.transactionId]
    );
    if (byReference.rows.length > 0) return byReference.rows[0].id;
  }
  return null;
}

async function applyEvent(client, order, event, provider) {
  if (event.status === 'paid') {
    if (order.status === 'paid' || order.status === 'refunded') {
      await client.query(
        `UPDATE orders SET payment_provider = $2, payment_reference = $3, payment_payload = $4, updated_at = now()
         WHERE id = $1`,
        [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
      );
      return { webhookStatus: 'processed', error: null };
    }

    const reservations = await client.query(
      `SELECT id, variant_id, quantity, status FROM inventory_reservations
       WHERE order_id = $1 ORDER BY id FOR UPDATE`,
      [order.id]
    );

    if (reservations.rows.length === 0) {
      await client.query(
        `UPDATE orders
         SET status = 'refund_pending', payment_status = 'paid', payment_provider = $2,
             payment_reference = $3, payment_payload = $4, failure_reason = 'Tiada resevasi stok; perlu semakan manual.',
             updated_at = now()
         WHERE id = $1`,
        [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
      );
      return { webhookStatus: 'processed', error: 'no reservations' };
    }

    const statuses = reservations.rows.map((row) => row.status);
    const allOwned = statuses.every((status) => status === 'held' || status === 'committed');

    if (allOwned) {
      await commitReservations(client, order.id);
      await client.query(
        `UPDATE orders
         SET status = 'paid', payment_status = 'paid', payment_provider = $2,
             payment_reference = $3, payment_payload = $4, failure_reason = NULL,
             paid_at = COALESCE(paid_at, now()), updated_at = now()
         WHERE id = $1`,
        [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
      );
      return { webhookStatus: 'processed', error: null };
    }

    // Payment settled after the hold expired or was released. Never oversell:
    // return any held stock and flag the order for manual refund.
    await releaseReservations(client, order.id, { restockCommitted: false });
    await client.query(
      `UPDATE orders
       SET status = 'refund_pending', payment_status = 'paid', payment_provider = $2,
           payment_reference = $3, payment_payload = $4,
           failure_reason = 'Stok tamat tempoh semasa pengesahan; perlu refund/semakan manual.',
           updated_at = now()
       WHERE id = $1`,
      [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
    );
    return { webhookStatus: 'processed', error: 'stock unavailable at payment' };
  }

  if (event.status === 'pending') {
    if (order.status === 'paid' || order.status === 'refunded') {
      await client.query(
        `UPDATE orders SET payment_provider = $2, payment_reference = $3, payment_payload = $4, updated_at = now()
         WHERE id = $1`,
        [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
      );
      return { webhookStatus: 'processed', error: null };
    }

    await client.query(
      `UPDATE orders
       SET payment_provider = COALESCE($2, payment_provider), payment_reference = COALESCE($3, payment_reference),
           payment_payload = $4, updated_at = now()
       WHERE id = $1`,
      [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
    );
    return { webhookStatus: 'processed', error: null };
  }

  if (event.status === 'failed') {
    if (order.status === 'refunded') return { webhookStatus: 'ignored', error: 'already refunded' };
    await releaseReservations(client, order.id, { restockCommitted: false });
    await client.query(
      `UPDATE orders
       SET status = 'cancelled', payment_status = 'failed', payment_provider = $2,
           payment_reference = COALESCE($3, payment_reference), payment_payload = $4,
           failure_reason = 'Pembayaran gagal.', cancelled_at = COALESCE(cancelled_at, now()), updated_at = now()
       WHERE id = $1`,
      [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
    );
    return { webhookStatus: 'processed', error: null };
  }

  if (event.status === 'refunded') {
    await releaseReservations(client, order.id, { restockCommitted: true });
    await client.query(
      `UPDATE orders
       SET status = 'refunded', payment_status = 'refunded', payment_provider = $2,
           payment_reference = COALESCE($3, payment_reference), payment_payload = $4,
           failure_reason = COALESCE(failure_reason, 'Pembayaran refahamkan.'), updated_at = now()
       WHERE id = $1`,
      [order.id, provider, event.transactionId, JSON.stringify({ raw: order.payment_payload, event })]
    );
    return { webhookStatus: 'processed', error: null };
  }

  return { webhookStatus: 'ignored', error: 'Unknown event status' };
}

export async function processPaymentWebhook({ provider, idempotencyKey, payload, eventType }) {
  return transaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO payment_webhooks (provider, idempotency_key, payload, status, event_type)
       VALUES ($1, $2, $3, 'received', $4)
       ON CONFLICT (provider, idempotency_key) DO NOTHING
       RETURNING id`,
      [provider, idempotencyKey, JSON.stringify(payload), eventType || null]
    );

    if (inserted.rows.length === 0) return { duplicate: true };

    const webhookId = inserted.rows[0].id;
    const event = normalizePaymentEvent(payload);
    const orderId = await findOrderId(client, event);

    if (!orderId) {
      await client.query(
        `UPDATE payment_webhooks SET status = 'ignored', processed_at = now(), error = 'Order not found'
         WHERE id = $1`,
        [webhookId]
      );
      return { ignored: true };
    }

    const order = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    const outcome = await applyEvent(client, order, event, provider);

    await client.query(
      `UPDATE payment_webhooks
       SET status = $2, order_id = $3, event_type = $4, error = $5, processed_at = now()
       WHERE id = $1`,
      [webhookId, outcome.webhookStatus, orderId, eventType || event.type, outcome.error]
    );

    return {
      duplicate: false,
      ignored: outcome.webhookStatus === 'ignored',
      orderId,
      orderStatus: order.status,
      paymentStatus: order.payment_status
    };
  });
}