import { AppError } from '../../utils/errors.js';
import { toSen } from '../../utils/money.js';
import { config } from '../../config.js';

function formBody(fields) {
  return new URLSearchParams(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)
  );
}

function toBillplzMobile(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('60')) return digits;
  if (digits.startsWith('0')) return `60${digits.slice(1)}`;
  return digits;
}

export async function createPayment({ order }) {
  if (!config.billplz.clientId || !config.billplz.collectionId) {
    throw new AppError(
      'Billplz is selected but BILLPLZ_API_SECRET and BILLPLZ_COLLECTION_ID are not set.',
      502,
      'PAYMENT_CONFIG_ERROR'
    );
  }

  const body = formBody({
    collection_id: config.billplz.collectionId,
    email: order.email,
    mobile: toBillplzMobile(order.phone),
    name: order.customer_name,
    amount: toSen(order.total),
    description: `Order ${order.order_code}`.slice(0, 100),
    callback_url: `${config.baseUrl}/webhooks/payments/billplz`,
    redirect_url: `${config.baseUrl}/orders/${encodeURIComponent(order.order_code)}?token=${encodeURIComponent(order.accessToken)}`,
    reference_1_label: 'Order',
    reference_1: order.order_code
  });

  const response = await fetch(`${config.billplz.baseUrl}/bills`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.billplz.clientId}:`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body,
    signal: AbortSignal.timeout(15_000)
  });

  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AppError('Billplz returned a non-JSON response.', 502, 'PAYMENT_PROVIDER_ERROR');
  }

  if (!response.ok || !payload.id) {
    throw new AppError(`Billplz error: ${text.slice(0, 300)}`, 502, 'PAYMENT_PROVIDER_ERROR');
  }

  return {
    provider: 'billplz',
    sessionId: payload.id,
    reference: payload.id,
    redirectUrl: payload.url || payload.redirect_url,
    raw: payload
  };
}