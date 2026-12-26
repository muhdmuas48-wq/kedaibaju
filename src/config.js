import 'dotenv/config';

const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (value, fallback) =>
  value === undefined || value === '' ? fallback : value === 'true' || value === '1' || value === 'yes';

const port = num(process.env.PORT, 3000);
const baseUrl = (process.env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port,
  baseUrl,
  databaseUrl: process.env.DATABASE_URL || '',
  usePglite: process.env.USE_PGLITE === '1',
  databaseSsl: !/sslmode=disable/i.test(process.env.DATABASE_URL || ''),
  sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 8),
  cookieSecure: process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true',
  paymentProvider: (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase(),
  mockPayments: bool(process.env.MOCK_PAYMENTS, true),
  paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || '',
  toyyibpay: {
    merchantPrivateKey: process.env.TOYYIBPAY_MERCHANT_PRIVATE_KEY || '',
    categoryCode: process.env.TOYYIBPAY_CATEGORY_CODE || '',
    baseUrl: (process.env.TOYYIBPAY_BASE_URL || 'https://toyyibpay.com/index.php/api').replace(/\/+$/, '')
  },
  billplz: {
    clientId: process.env.BILLPLZ_API_SECRET || '',
    collectionId: process.env.BILLPLZ_COLLECTION_ID || '',
    baseUrl: (process.env.BILLPLZ_BASE_URL || 'https://billplz.com/api').replace(/\/+$/, '')
  },
  shipping: {
    semenanjung: { base: 7.9, perKg: 2.1, freeOver: 149 },
    sabah_sarawak: { base: 14.9, perKg: 3.2, freeOver: 249 }
  }
};

export function assertConfig() {
  if (!config.usePglite && !config.databaseUrl) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env and provide a Neon PostgreSQL pooled connection string, or set USE_PGLITE=1 for local tests.'
    );
  }
  if (config.nodeEnv === 'production' && !config.databaseUrl) {
    throw new Error('PRODUCTION requires DATABASE_URL.');
  }
}