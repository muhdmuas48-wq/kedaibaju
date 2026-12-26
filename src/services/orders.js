import crypto from 'node:crypto';
import { query, transaction } from '../db.js';
import { randomToken, sha256 } from '../auth.js';
import { fromSen, toSen } from '../utils/money.js';
import { AppError, NotFoundError, OutOfStockError, ValidationError } from '../utils/errors.js';
import { normalizeItemQuantities, validateOrderLimits } from './pricing.js';
import { resolveDiscount, consumeDiscount } from './discounts.js';
import { calculateShippingSen, shippingZoneForState } from './shipping.js';
import { releaseReservations } from './inventory.js';
import { createPayment } from './payments/index.js';
import { isValidEmail, isValidPhone, isValidPostcode, normalizePhone, states } from '../utils/validate.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateOrderCode() {
  const bytes = crypto.randomBytes(10);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `RAYA-${code}`;
}

function validateCheckoutInput({ customer, address, items }) {
  if (!customer || !address) throw new ValidationError('Maklumat pesanan tidak lengkap.');

  const name = String(customer.name || '').trim();
  const email = String(customer.email || '').trim().toLowerCase();
  const phone = normalizePhone(customer.phone);
  const addressLine1 = String(address.address_line1 || '').trim();
  const addressLine2 = String(address.address_line2 || '').trim();
  const city = String(address.city || '').trim();
  const postcode = String(address.postcode || '').trim();
  const state = String(address.state || '').trim();

  if (name.length < 2) throw new ValidationError('Nama penerima terlalu pendek.');
  if (!isValidEmail(email)) throw new ValidationError('Emil tidak sah.');
  if (!isValidPhone(phone)) throw new ValidationError('No. telefon mesti format MY (contoh 0123456789).');
  if (addressLine1.length < 5) throw new ValidationError('Alamat penghantaran terlalu pendek.');
  if (city.length < 2) throw new ValidationError('Bandar/kota diperlukan.');
  if (!isValidPostcode(postcode)) throw new ValidationError('Poskod mesti 5 digit.');
  if (!states.includes(state)) throw new ValidationError('Negeri tidak sah.');

  return {
    customer: { name, email, phone },
    address: { address_line1: addressLine1, address_line2: addressLine2, city, postcode, state }
  };
}

async function insertOrderItems(client, order, normalized, variantMap) {
  for (const item of normalized) {
    const variant = variantMap.get(item.variantId);
    const unitPriceSen = toSen(variant.price);
    const lineTotalSen = unitPriceSen * item.quantity;
    const images = Array.isArray(variant.image_urls) ? variant.image_urls : [];
    const variantLabel = [variant.size, variant.color].filter(Boolean).join(' · ');

    await client.query(
      `INSERT INTO order_items
        (order_id, variant_id, product_id, product_name, variant_label, image_url, quantity, unit_price, line_total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        order.id,
        variant.id,
        variant.product_id,
        variant.product_name,
        variantLabel,
        images[0] || null,
        item.quantity,
        fromSen(unitPriceSen),
        fromSen(lineTotalSen)
      ]
    );
  }
}

async function holdStockAndCreateReservations(client, orderId, normalized, expiresAt) {
  for (const item of [...normalized].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    const updated = await client.query(
      `UPDATE product_variants
       SET stock_quantity = stock_quantity - $2, updated_at = now()
       WHERE id = $1 AND stock_quantity >= $2
       RETURNING id`,
      [item.variantId, item.quantity]
    );
    if (updated.rowCount === 0) throw new OutOfStockError('Stok tidak mencukupi untuk satu atau lebih item.');

    await client.query(
      `INSERT INTO inventory_reservations (order_id, variant_id, quantity, status, expires_at)
       VALUES ($1,$2,$3,'held',$4)`,
      [orderId, item.variantId, item.quantity, expiresAt]
    );
  }
}

async function createOrderOnce({ customer, address, items, couponCode, waitingToken }) {
  return transaction(async (client) => {
    const settings = (await client.query('SELECT * FROM store_settings WHERE id = 1 LIMIT 1')).rows[0];
    if (!settings.sales_open) {
      throw new AppError('Jualan sedang ditutup. Silakan cuba kemudian.', 409, 'SALES_CLOSED');
    }
    if (new Date() < settings.launch_at) {
      throw new AppError('Jualan belum mula.', 409, 'NOT_LAUNCHED');
    }

    validateOrderLimits(items, settings);

    const ids = items.map((item) => item.variantId);
    const variantResult = await client.query(
      `SELECT v.*, p.name AS product_name, p.slug AS product_slug, p.image_urls,
              p.fulfillment_mode, p.pre_order_lead_days, p.is_active AS product_active
       FROM product_variants v
       JOIN products p ON p.id = v.product_id
       WHERE v.id = ANY($1::uuid[])
       ORDER BY v.id
       FOR UPDATE`,
      [ids]
    );

    if (variantResult.rows.length !== ids.length) {
      throw new ValidationError('Ada varian dalam keranjang yang tidak lagi tersedia.');
    }

    const variantMap = new Map(variantResult.rows.map((variant) => [variant.id, variant]));
    let subtotalSen = 0;
    let weightGrams = 0;

    for (const item of items) {
      const variant = variantMap.get(item.variantId);
      if (!variant.is_active || !variant.product_active) {
        throw new ValidationError('Ada varian dalam keranjang yang kini tidak aktif.');
      }
      if (Number(variant.stock_quantity) < item.quantity) {
        throw new OutOfStockError('Stok tidak mencukupi. Silakan pilih kuantiti atau varian lain.');
      }
      subtotalSen += toSen(variant.price) * item.quantity;
      weightGrams += Number(variant.weight_grams) * item.quantity;
    }

    const coupon = couponCode ? await resolveDiscount(client, couponCode, subtotalSen) : null;
    const discountSen = coupon?.discountSen || 0;
    const merchandiseSen = subtotalSen - discountSen;
    const shippingSen = calculateShippingSen({
      state: address.state,
      merchandiseSen,
      weightGrams
    });
    const totalSen = merchandiseSen + shippingSen;

    const orderCode = generateOrderCode();
    const accessToken = randomToken(32);

    const orderResult = await client.query(
      `INSERT INTO orders (
        order_code, access_token_hash, customer_name, email, phone,
        address_line1, address_line2, city, postcode, state, shipping_zone,
        subtotal, shipping_fee, discount_amount, total, discount_code, status, payment_status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending_payment','pending')
       RETURNING *`,
      [
        orderCode,
        sha256(accessToken),
        customer.name,
        customer.email,
        customer.phone,
        address.address_line1,
        address.address_line2,
        address.city,
        address.postcode,
        address.state,
        shippingZoneForState(address.state),
        fromSen(subtotalSen),
        fromSen(shippingSen),
        fromSen(discountSen),
        fromSen(totalSen),
        coupon?.code || null
      ]
    );

    const order = orderResult.rows[0];
    await insertOrderItems(client, order, items, variantMap);

    const expiresAt = new Date(Date.now() + settings.payment_hold_minutes * 60_000);
    await holdStockAndCreateReservations(client, order.id, items, expiresAt);

    if (coupon) await consumeDiscount(client, coupon);

    if (settings.waiting_room_enabled) {
      if (!waitingToken) throw new AppError('Sila masuk melalui ruang tunggu sebelum check-out.', 403, 'WAITING_REQUIRED');
      const consumed = await client.query(
        `UPDATE waiting_room_entries
         SET order_id = $2
         WHERE token = $1 AND status = 'admitted' AND order_id IS NULL
         RETURNING id`,
        [String(waitingToken), order.id]
      );
      if (consumed.rowCount === 0) {
        throw new AppError('Tempahan ruang tunggu tidak sah atau telah digunakan.', 403, 'WAITING_INVALID');
      }
    }

    return { ...order, accessToken };
  });
}

export async function createOrder(input) {
  const { customer, address } = validateCheckoutInput({
    customer: input.customer,
    address: input.address,
    items: input.items
  });

  const items = normalizeItemQuantities(input.items);
  let lastError;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const order = await createOrderOnce({
        customer,
        address,
        items,
        couponCode: input.couponCode,
        waitingToken: input.waitingToken
      });

      let payment;
      try {
        payment = await createPayment({ order, items });
        await query(
          `UPDATE orders
           SET payment_provider = $2, payment_reference = $3, payment_payload = $4, updated_at = now()
           WHERE id = $1`,
          [
            order.id,
            payment.provider,
            payment.reference || null,
            payment.raw ? JSON.stringify(payment.raw) : null
          ]
        );
      } catch (paymentError) {
        await cancelOrderBeforePayment(order.id, paymentError.message);
        throw paymentError;
      }

      return { ...order, accessToken: order.accessToken, payment };
    } catch (error) {
      lastError = error;
      if (error.code === '23505' && /order_code/i.test(error.message)) continue;
      throw error;
    }
  }

  throw lastError || new Error('Guna mencipta pesanan.');
}

export async function cancelOrderBeforePayment(orderId, reason) {
  return transaction(async (client) => {
    const order = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    if (!order) return false;
    if (order.status !== 'pending_payment') return false;

    await releaseReservations(client, orderId, { restockCommitted: false });
    await client.query(
      `UPDATE orders
       SET status = 'cancelled', payment_status = 'failed', failure_reason = $2,
           cancelled_at = now(), updated_at = now()
       WHERE id = $1`,
      [orderId, reason]
    );
    return true;
  });
}

export async function getOrderForAccess(orderCode, token) {
  if (!orderCode || !token) return null;
  const result = await query(
    `SELECT o.*,
            oi.id AS order_item_id, oi.variant_id, oi.product_id,
            oi.product_name, oi.variant_label, oi.image_url,
            oi.quantity, oi.unit_price, oi.line_total
     FROM orders o
     LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE o.order_code = $1 AND o.access_token_hash = $2
     ORDER BY oi.id`,
    [String(orderCode), sha256(token)]
  );

  if (result.rows.length === 0) return null;
  const first = result.rows[0];
  const items = result.rows
    .filter((row) => row.order_item_id)
    .map((row) => ({
      id: row.order_item_id,
      variantId: row.variant_id,
      productId: row.product_id,
      productName: row.product_name,
      variantLabel: row.variant_label,
      imageUrl: row.image_url,
      quantity: Number(row.quantity),
      unitPrice: Number(row.unit_price),
      lineTotal: Number(row.line_total)
    }));

  return {
    id: first.id,
    orderCode: first.order_code,
    status: first.status,
    paymentStatus: first.payment_status,
    paymentProvider: first.payment_provider,
    paymentReference: first.payment_reference,
    failureReason: first.failure_reason,
    customerName: first.customer_name,
    email: first.email,
    phone: first.phone,
    address: {
      address_line1: first.address_line1,
      address_line2: first.address_line2,
      city: first.city,
      postcode: first.postcode,
      state: first.state,
      shippingZone: first.shipping_zone
    },
    subtotal: Number(first.subtotal),
    shippingFee: Number(first.shipping_fee),
    discountAmount: Number(first.discount_amount),
    total: Number(first.total),
    discountCode: first.discount_code,
    createdAt: first.created_at,
    updatedAt: first.updated_at,
    paidAt: first.paid_at,
    cancelledAt: first.cancelled_at,
    items
  };
}

export async function getAdminOrderById(orderId) {
  const orderResult = await query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [orderId]);
  if (orderResult.rows.length === 0) return null;
  const order = orderResult.rows[0];

  const itemsResult = await query(
    `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
    [orderId]
  );

  const reservationsResult = await query(
    `SELECT r.*, v.sku, v.size, v.color, p.name AS product_name
     FROM inventory_reservations r
     JOIN product_variants v ON v.id = r.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE r.order_id = $1
     ORDER BY r.created_at`,
    [orderId]
  );

  const webhooksResult = await query(
    `SELECT id, provider, idempotency_key, event_type, status, order_id, error, received_at, processed_at
     FROM payment_webhooks
     WHERE order_id = $1
     ORDER BY received_at DESC
     LIMIT 20`,
    [orderId]
  );

  return {
    ...order,
    subtotal: Number(order.subtotal),
    shippingFee: Number(order.shipping_fee),
    discountAmount: Number(order.discount_amount),
    total: Number(order.total),
    items: itemsResult.rows.map((item) => ({
      ...item,
      unit_price: Number(item.unit_price),
      line_total: Number(item.line_total)
    })),
    reservations: reservationsResult.rows,
    webhooks: webhooksResult.rows
  };
}

export async function adminCancelOrder(orderId, reason) {
  return transaction(async (client) => {
    const order = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    if (!order) throw new NotFoundError('Pesanan tidak dijumpai.');
    if (!['pending_payment', 'failed', 'cancelled', 'refund_pending'].includes(order.status)) {
      throw new AppError('Pesanan berbayar perlu difahamkan sebagai refund, bukan batal.', 409, 'INVALID_STATUS');
    }
    if (order.payment_status === 'paid') {
      throw new AppError('Pesanan berbayar perlu difahamkan sebagai refund.', 409, 'INVALID_STATUS');
    }

    await releaseReservations(client, orderId, { restockCommitted: false });
    await client.query(
      `UPDATE orders
       SET status = 'cancelled', payment_status = 'failed', failure_reason = $2,
           cancelled_at = now(), updated_at = now()
       WHERE id = $1`,
      [orderId, reason || 'Dibatalkan oleh admin']
    );
    return { ok: true };
  });
}

export async function adminRefundOrder(orderId, reason) {
  return transaction(async (client) => {
    const order = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    if (!order) throw new NotFoundError('Pesanan tidak dijumpai.');
    if (!['paid', 'refund_pending'].includes(order.status)) {
      throw new AppError('Hanya pesanan berbayar atau menunggu refund yang boleh difahamkan.', 409, 'INVALID_STATUS');
    }

    await releaseReservations(client, orderId, { restockCommitted: true });

    await client.query(
      `UPDATE orders
       SET status = 'refunded', payment_status = 'refunded', failure_reason = $2,
           cancelled_at = COALESCE(cancelled_at, now()), updated_at = now()
       WHERE id = $1`,
      [orderId, reason || 'Difahamkan oleh admin']
    );
    return { ok: true };
  });
}