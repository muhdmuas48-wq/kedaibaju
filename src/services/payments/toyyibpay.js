import { AppError } from '../../utils/errors.js';
import { toSen } from '../../utils/money.js';
import { config } from '../../config.js';

function formBody(fields) {
  return new URLSearchParams(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)
  );
}

function normalizePhoneForToyyib(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('60') && digits.length === 12) return `0${digits.slice(2)}`;
  return digits;
}

function extractBillCode(payload) {
  const first = Array.isArray(payload) ? payload[0] : payload;
  if (!first) throw new AppError('ToyyibPay returned an empty response.', 502, 'PAYMENT_PROVIDER_ERROR');
  const billCode = first.billCode || first.bill_code || first.code;
  if (!billCode) {
    throw new AppError(first.message || 'ToyyibPay did not return a bill code.', 502, 'PAYMENT_PROVIDER_ERROR');
  }
  return billCode;
}

export async function createPayment({ order }) {
  if (!config.toyyibpay.merchantPrivateKey || !config.toyyibpay.categoryCode) {
    throw new AppError(
      'ToyyibPay is selected but TOYYIBPAY_MERCHANT_PRIVATE_KEY and TOYYIBPAY_CATEGORY_CODE are not set.',
      502,
      'PAYMENT_CONFIG_ERROR'
    );
  }

  const amountSen = toSen(order.total);
  const returnUrl = `${config.baseUrl}/orders/${encodeURIComponent(order.order_code)}?token=${encodeURIComponent(order.accessToken)}`;
  const callbackUrl = `${config.baseUrl}/webhooks/payments/toyyibpay`;

  const body = formBody({
    userSecretKey: config.toyyibpay.merchantPrivateKey,
    categoryCode: config.toyyibpay.categoryCode,
    billName: 'Raya Drop',
    billDescription: `Order ${order.order_code.replace(/-/g, '')}`.slice(0, 100),
    billPriceSetting: 1,
    billPayorInfo: 1,
    billAmount: amountSen,
    billReturnUrl: returnUrl,
    billCallbackUrl: callbackUrl,
    billExternalReferenceNo: order.order_code,
    billTo: order.customer_name,
    billEmail: order.email,
    billPhone: normalizePhoneForToyyib(order.phone),
    billPaymentChannel: 0,
    billExpiryDays: 1
  });

  const response = await fetch(`${config.toyyibpay.baseUrl}/createBill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000)
  });

  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AppError('ToyyibPay returned a non-JSON response.', 502, 'PAYMENT_PROVIDER_ERROR');
  }

  if (!response.ok) {
    throw new AppError(`ToyyibPay error: ${text.slice(0, 300)}`, 502, 'PAYMENT_PROVIDER_ERROR');
  }

  const billCode = extractBillCode(payload);
  return {
    provider: 'toyibpay',
    sessionId: billCode,
    reference: billCode,
    redirectUrl: `https://toyyibpay.com/${encodeURIComponent(billCode)}`,
    raw: payload
  };
}