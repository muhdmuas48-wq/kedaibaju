import express from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { query } from '../db.js';
import { getCartLines, buildQuote, quoteForCheckout } from '../services/cart.js';
import { createOrder, getOrderForAccess } from '../services/orders.js';
import { enterWaitingRoom, getWaitingStatus, waitingSessionKey } from '../services/waitingRoom.js';
import { createMockWebhook } from '../services/payments/index.js';
import { processPaymentWebhook } from '../services/webhooks.js';
import { AppError } from '../utils/errors.js';
import { normalizeItemQuantities } from '../services/pricing.js';

const router = express.Router();

const checkoutLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percubaan check-out. Sila cuba kemudian.' }
});

const waitingLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan ruang tunggu.' }
});

const mockPaymentLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percubaan pembayaran mock.' }
});

function orderJson(order) {
  return {
    orderCode: order.orderCode,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentProvider: order.paymentProvider,
    paymentReference: order.paymentReference,
    failureReason: order.failureReason,
    customer: {
      name: order.customerName,
      email: order.email,
      phone: order.phone
    },
    address: order.address,
    totals: {
      subtotal: order.subtotal,
      shippingFee: order.shippingFee,
      discountAmount: order.discountAmount,
      total: order.total,
      discountCode: order.discountCode
    },
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    paidAt: order.paidAt,
    cancelledAt: order.cancelledAt,
    items: order.items
  };
}

router.get('/settings', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT sales_open, launch_at, waiting_room_enabled, max_items_per_order, max_quantity_per_variant
       FROM store_settings WHERE id = 1 LIMIT 1`
    );
    const settings = result.rows[0];
    return res.json({
      salesOpen: settings.sales_open,
      launchAt: settings.launch_at,
      waitingRoomEnabled: settings.waiting_room_enabled,
      maxItemsPerOrder: settings.max_items_per_order,
      maxQuantityPerVariant: settings.max_quantity_per_variant,
      paymentProvider: config.paymentProvider
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/cart', async (req, res, next) => {
  try {
    const items = normalizeItemQuantities(req.body?.items);
    const lines = await getCartLines(items);
    return res.json({ items: lines });
  } catch (error) {
    return next(error);
  }
});

router.post('/cart/quote', async (req, res, next) => {
  try {
    const quote = await quoteForCheckout(req.body || {});
    return res.json(quote);
  } catch (error) {
    return next(error);
  }
});

router.post('/waiting/enter', waitingLimiter, async (req, res, next) => {
  try {
    const result = await enterWaitingRoom(waitingSessionKey(req));
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.get('/waiting/:token', async (req, res, next) => {
  try {
    const status = await getWaitingStatus(req.params.token);
    return res.json(status);
  } catch (error) {
    return next(error);
  }
});

router.post('/checkout', checkoutLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    const settings = (await query('SELECT waiting_room_enabled FROM store_settings WHERE id = 1 LIMIT 1')).rows[0];
    const waitingToken = settings.waiting_room_enabled ? body.waitingToken : null;

    const result = await createOrder({
      customer: body.customer,
      address: body.address,
      items: body.items,
      couponCode: body.couponCode,
      waitingToken
    });
    const order = await getOrderForAccess(result.order_code, result.accessToken);
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');

    return res.status(201).json({
      order: orderJson(order),
      orderUrl: `/orders/${encodeURIComponent(order.orderCode)}?token=${encodeURIComponent(result.accessToken)}`,
      payment: result.payment
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'WAITING_REQUIRED') {
      return res.status(403).json({ error: error.message, code: error.code, waitingRequired: true });
    }
    return next(error);
  }
});

router.get('/orders/:code', async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    const order = await getOrderForAccess(req.params.code, token);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    return res.json(orderJson(order));
  } catch (error) {
    return next(error);
  }
});

router.post('/orders/:code/mock-payment', mockPaymentLimiter, async (req, res, next) => {
  try {
    if (config.paymentProvider !== 'mock' || !config.mockPayments) {
      return res.status(400).json({ error: 'Mock payments are not enabled.' });
    }
    const outcome = req.body?.outcome === 'failed' ? 'failed' : 'paid';
    const token = String(req.body?.token || req.query.token || '');
    const order = await getOrderForAccess(req.params.code, token);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (order.status !== 'pending_payment') {
      return res.status(409).json({ error: `Order is already ${order.status}.` });
    }

    const fresh = await query('SELECT * FROM orders WHERE order_code = $1 LIMIT 1', [order.orderCode]);
    const orderRow = fresh.rows[0];
    const mock = createMockWebhook(orderRow, outcome);
    const webhookUrl = `${req.protocol}://${req.get('host')}/webhooks/payments/mock`;

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': mock.idempotencyKey,
        'X-Signature': mock.signature
      },
      body: mock.raw
    });

    if (!response.ok) {
      const text = await response.text();
      return res.status(502).json({ error: `Mock webhook failed: ${text}` });
    }

    const updated = await getOrderForAccess(order.orderCode, token);
    return res.json({ order: orderJson(updated), outcome });
  } catch (error) {
    return next(error);
  }
});

export default router;