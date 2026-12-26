import { transaction } from '../db.js';

/**
 * Stock is decremented when a reservation is created. Committing a payment keeps
 * the decrement; releasing/restocking increments it. Every transition is guarded
 * by the reservation status so retries and duplicate webhooks cannot double-restore.
 */
export async function commitReservations(client, orderId) {
  const result = await client.query(
    `UPDATE inventory_reservations
     SET status = 'committed', updated_at = now()
     WHERE order_id = $1 AND status = 'held'
     RETURNING id`,
    [orderId]
  );
  return result.rowCount;
}

export async function releaseReservations(client, orderId, { restockCommitted = false } = {}) {
  const statuses = restockCommitted ? ['held', 'committed'] : ['held'];

  const reservations = await client.query(
    `SELECT id, variant_id, quantity, status
     FROM inventory_reservations
     WHERE order_id = $1 AND status = ANY($2::text[])
     ORDER BY id
     FOR UPDATE`,
    [orderId, statuses]
  );

  let restored = 0;
  for (const reservation of reservations.rows) {
    const updated = await client.query(
      `UPDATE inventory_reservations
       SET status = 'released', updated_at = now()
       WHERE id = $1 AND status = ANY($2::text[])
       RETURNING variant_id, quantity`,
      [reservation.id, statuses]
    );
    if (updated.rowCount === 0) continue;

    await client.query(
      `UPDATE product_variants
       SET stock_quantity = stock_quantity + $2, updated_at = now()
       WHERE id = $1`,
      [updated.rows[0].variant_id, updated.rows[0].quantity]
    );
    restored += 1;
  }
  return restored;
}

export async function expireInventoryAndOrders() {
  return transaction(async (client) => {
    const expired = await client.query(
      `SELECT id, variant_id, quantity
       FROM inventory_reservations
       WHERE status = 'held' AND expires_at <= now()
       ORDER BY id
       FOR UPDATE SKIP LOCKED`
    );

    let expiredReservations = 0;
    for (const reservation of expired.rows) {
      const updated = await client.query(
        `UPDATE inventory_reservations
         SET status = 'expired', updated_at = now()
         WHERE id = $1 AND status = 'held'
         RETURNING variant_id, quantity`,
        [reservation.id]
      );
      if (updated.rowCount === 0) continue;

      await client.query(
        `UPDATE product_variants
         SET stock_quantity = stock_quantity + $2, updated_at = now()
         WHERE id = $1`,
        [updated.rows[0].variant_id, updated.rows[0].quantity]
      );
      expiredReservations += 1;
    }

    const staleOrders = await client.query(
      `SELECT id FROM orders
       WHERE status = 'pending_payment'
         AND NOT EXISTS (
           SELECT 1 FROM inventory_reservations r
           WHERE r.order_id = orders.id AND r.status = 'held'
         )
       ORDER BY created_at
       FOR UPDATE OF orders SKIP LOCKED`
    );

    let cancelledOrders = 0;
    for (const order of staleOrders.rows) {
      const result = await client.query(
        `UPDATE orders
         SET status = 'cancelled', payment_status = 'failed',
             failure_reason = 'Resevasi stok tamat tempoh',
             cancelled_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'pending_payment'
         RETURNING id`,
        [order.id]
      );
      if (result.rowCount > 0) {
        // Release any remaining held rows that disappeared concurrently.
        await releaseReservations(client, order.id, { restockCommitted: false });
        cancelledOrders += 1;
      }
    }

    return { expiredReservations, cancelledOrders };
  });
}