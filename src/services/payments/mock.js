import crypto from 'node:crypto';
import { AppError } from '../../utils/errors.js';
import { toSen } from '../../utils/money.js';
import { config } from '../../config.js';

export async function createPayment({ order }) {
  if (!config.mockPayments) {
    throw new AppError('Mock payments are disabled. Set MOCK_PAYMENTS=true for local testing.', 503, 'MOCK_DISABLED');
  }
  if (!config.paymentWebhookSecret) {
    throw new AppError('PAYMENT_WEBHOOK_SECRET must be set for mock webhooks.', 500, 'CONFIG_ERROR');
  }

  const transactionId = `MOCK-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  return {
    provider: 'mock',
    sessionId: `mock_${order.id}`,
    reference: transactionId,
    redirectUrl: `/payments/mock/${encodeURIComponent(order.order_code)}?token=${encodeURIComponent(order.accessToken)}`,
    raw: { provider: 'mock', transactionId }
  };
}

export function createMockWebhook(order, outcome) {
  const eventId = `mock_${order.id}_${Date.now()}_${crypto.randomUUID()}`;
  const paid = outcome === 'paid';
  const payload = {
    id: eventId,
    type: paid ? 'payment.succeeded' : 'payment.failed',
    data: {
      orderCode: order.order_code,
      orderId: order.id,
      transactionId: `MOCK-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      amount: toSen(order.total),
      status: paid ? 'paid' : 'failed'
    }
  };

  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac('sha256', config.paymentWebhookSecret).update(raw).digest('hex');
  return { provider: 'mock', idempotencyKey: eventId, payload, raw, signature };
}