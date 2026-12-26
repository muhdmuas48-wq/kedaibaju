import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.USE_PGLITE = '1';
process.env.PAYMENT_PROVIDER = 'mock';
process.env.MOCK_PAYMENTS = 'true';
process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook_secret_1234567890';
process.env.ADMIN_EMAIL = 'admin@raya.drop';
process.env.ADMIN_PASSWORD = 'TestPassword-123!';
process.env.SEED_DEMO = 'true';

const { runMigrations } = await import('../scripts/migrate.js');
const { seedDatabase } = await import('../scripts/seed.js');
const { createApp } = await import('../src/app.js');
const { query, close } = await import('../src/db.js');
const { config } = await import('../src/config.js');
const { admitWaitingRoom } = await import('../src/services/waitingRoom.js');
const { expireInventoryAndOrders } = await import('../src/services/inventory.js');
const crypto = await import('node:crypto');

let server;
let base;
let adminCookie = '';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

async function startServer() {
  await runMigrations();
  await query(
    `TRUNCATE TABLE payment_webhooks, inventory_reservations, order_items, orders,
     discount_codes, product_variants, products, admin_sessions, users, store_settings
     RESTART IDENTITY CASCADE`
  );
  await seedDatabase();
  const app = createApp();
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  config.baseUrl = base;
}

async function stopServer() {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
  await close();
}

function headers(extra = {}) {
  return {
    origin: base,
    'content-type': 'application/x-www-form-urlencoded',
    ...extra
  };
}

async function loginAdmin() {
  const response = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, next: '/admin' })
  });
  assert.equal(response.status, 302);
  const setCookies = response.headers.getSetCookie?.() || [];
  const cookie = setCookies.find((value) => value.startsWith('raya_admin='));
  assert.ok(cookie, 'Admin session cookie was not set.');
  adminCookie = cookie.split(';')[0];
}

async function jsonFetch(path, options = {}) {
  const response = await fetch(`${base}${path}`, { redirect: 'manual', ...options });
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { response, body, text };
}

async function enterWaiting() {
  const { response, body } = await jsonFetch('/api/waiting/enter', {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(response.status, 200);
  if (body.admitted) return { token: null, admitted: true };
  await admitWaitingRoom();
  return body;
}

async function checkout(variantId, quantity, waitingToken, email, couponCode = null) {
  return jsonFetch('/api/checkout', {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({
      customer: {
        name: 'Test Customer',
        email: email || `test-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`,
        phone: '0123456789'
      },
      address: {
        address_line1: '12 Jalan Test',
        address_line2: 'Taman Test',
        city: 'Kuala Lumpur',
        postcode: '50000',
        state: 'Selangor'
      },
      items: [{ variantId, quantity }],
      couponCode,
      waitingToken: waitingToken || null
    })
  });
}

async function stockForSku(sku) {
  const result = await query('SELECT stock_quantity FROM product_variants WHERE sku = $1 LIMIT 1', [sku]);
  return Number(result.rows[0].stock_quantity);
}

async function mockPayment(orderCode, token, outcome = 'paid') {
  return jsonFetch(`/api/orders/${encodeURIComponent(orderCode)}/mock-payment`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ outcome, token })
  });
}

function signPayload(raw, secret = process.env.PAYMENT_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

async function createProduct({ name, slug, sku, stock = 3, price = 100, category = 'kurung', familyIndexes = [] }) {
  const form = new URLSearchParams();
  form.set('name', name);
  form.set('slug', slug);
  form.set('category', category);
  form.set('description', 'Produk ujian.');
  form.set('story', 'Cerita ujian.');
  form.set('price', String(price));
  form.set('fulfillment_mode', 'ready');
  form.set('pre_order_lead_days', '0');
  form.set('low_stock_threshold', '3');
  form.set('is_active', '1');
  form.set('image_urls', '/images/kurung-1.svg');
  form.set('size_chart', JSON.stringify({ S: 'Peft 34 cm / Lingkar 96 cm' }));
  form.append('variant_id[]', '');
  form.append('variant_sku[]', sku);
  form.append('variant_size[]', 'M');
  form.append('variant_color[]', 'Ujian');
  form.append('variant_price[]', String(price));
  form.append('variant_stock[]', String(stock));
  form.append('variant_weight[]', '600');
  form.append('variant_active[]', '1');
  if (familyIndexes.includes(0)) form.append('variant_family[]', '0');

  const { response } = await jsonFetch('/admin/products', {
    method: 'POST',
    headers: headers({ cookie: adminCookie }),
    body: form
  });
  assert.equal(response.status, 302);
}

async function updateProductStock(slug, sku, stock) {
  const productResult = await query('SELECT id FROM products WHERE slug = $1 LIMIT 1', [slug]);
  const productId = productResult.rows[0].id;
  const variantResult = await query('SELECT id FROM product_variants WHERE sku = $1 LIMIT 1', [sku]);
  const variantId = variantResult.rows[0].id;

  const form = new URLSearchParams();
  form.set('name', 'Produk Ujian');
  form.set('slug', slug);
  form.set('category', 'kurung');
  form.set('description', 'Produk ujian.');
  form.set('story', 'Cerita ujian.');
  form.set('price', '100');
  form.set('fulfillment_mode', 'ready');
  form.set('pre_order_lead_days', '0');
  form.set('low_stock_threshold', '3');
  form.set('is_active', '1');
  form.set('image_urls', '/images/kurung-1.svg');
  form.set('size_chart', JSON.stringify({ S: 'Peft 34 cm / Lingkar 96 cm' }));
  form.append('variant_id[]', variantId);
  form.append('variant_sku[]', sku);
  form.append('variant_size[]', 'M');
  form.append('variant_color[]', 'Ujian');
  form.append('variant_price[]', '100');
  form.append('variant_stock[]', String(stock));
  form.append('variant_weight[]', '600');
  form.append('variant_active[]', '1');
  form.append('variant_family[]', '');

  const { response } = await jsonFetch(`/admin/products/${productId}`, {
    method: 'POST',
    headers: headers({ cookie: adminCookie }),
    body: form
  });
  assert.equal(response.status, 302);
}

before(startServer);

after(stopServer);

test('katalog, halaman produk, dan login admin berfungsi', async () => {
  const home = await jsonFetch('/');
  assert.equal(home.response.status, 200);
  assert.match(home.text, /Katalog/);

  const product = await jsonFetch('/products/baju-melayu-musafir');
  assert.equal(product.response.status, 200);
  assert.match(product.text, /Baju Melayu Musafir/);
  assert.match(product.text, /Carta saiz/);
  assert.match(product.text, /<option value="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"[^>]*>/);

  const loginPage = await jsonFetch('/admin/login');
  assert.equal(loginPage.response.status, 200);
  assert.match(loginPage.text, /Log masuk panel/);

  await loginAdmin();
  const dashboard = await jsonFetch('/admin', { headers: { cookie: adminCookie, origin: base } });
  assert.equal(dashboard.response.status, 200);
  assert.match(dashboard.text, /Dashboard/);
});

test('CRUD produk dan varian dalam panel admin', async () => {
  const slug = `test-produk-${Date.now()}`;
  const sku = `TEST-${Date.now().toString(36).toUpperCase()}-M`;
  await createProduct({ name: 'Produk Ujian', slug, sku, stock: 3, price: 120 });

  const stockBefore = await stockForSku(sku);
  assert.equal(stockBefore, 3);

  await updateProductStock(slug, sku, 7);
  assert.equal(await stockForSku(sku), 7);

  const productResult = await query('SELECT id FROM products WHERE slug = $1 LIMIT 1', [slug]);
  const productId = productResult.rows[0].id;
  const del = await jsonFetch(`/admin/products/${productId}/delete`, {
    method: 'POST',
    headers: headers({ cookie: adminCookie })
  });
  assert.equal(del.response.status, 302);
  const afterDelete = await query('SELECT id FROM products WHERE id = $1 LIMIT 1', [productId]);
  assert.equal(afterDelete.rows.length, 0);
});

test('varian set keluarga disimpan dengan betul', async () => {
  const slug = `test-family-${Date.now()}`;
  const sku = `FAM-${Date.now().toString(36).toUpperCase()}-M`;
  await createProduct({ name: 'Produk Keluarga', slug, sku, stock: 2, price: 200, familyIndexes: [0] });

  const row = await query(
    `SELECT v.is_family_set FROM product_variants v WHERE v.sku = $1 LIMIT 1`,
    [sku]
  );
  assert.equal(row.rows[0].is_family_set, true);

  const productResult = await query('SELECT id FROM products WHERE slug = $1 LIMIT 1', [slug]);
  const del = await jsonFetch(`/admin/products/${productResult.rows[0].id}/delete`, {
    method: 'POST',
    headers: headers({ cookie: adminCookie })
  });
  assert.equal(del.response.status, 302);
});

test('checkout, mock pembayaran berjaya, dan idempotency webhook', async () => {
  const product = await query(
    `SELECT v.id, v.sku, v.stock_quantity
     FROM product_variants v
     JOIN products p ON p.id = v.product_id
     WHERE p.slug = 'baju-melayu-musafir' AND v.sku = 'BM-MUS-M-NEROLI'
     LIMIT 1`
  );
  const variantId = product.rows[0].id;
  const before = Number(product.rows[0].stock_quantity);

  const waiting = await enterWaiting();
  const checkoutResult = await checkout(variantId, 1, waiting.token, undefined, 'RAYA10');
  assert.equal(checkoutResult.response.status, 201, JSON.stringify(checkoutResult.body));
  assert.equal(checkoutResult.body.order.status, 'pending_payment');
  assert.equal(checkoutResult.body.payment.provider, 'mock');
  assert.ok(Math.abs(Number(checkoutResult.body.order.totals.discountAmount) - 18.9) < 0.01);
  assert.ok(Number(checkoutResult.body.order.totals.total) < Number(checkoutResult.body.order.totals.subtotal));
  assert.equal(await stockForSku('BM-MUS-M-NEROLI'), before - 1);

  const orderUrl = new URL(checkoutResult.body.orderUrl, base);
  const token = orderUrl.searchParams.get('token');
  const paid = await mockPayment(checkoutResult.body.order.orderCode, token, 'paid');
  assert.equal(paid.response.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.order.status, 'paid');
  assert.equal(paid.body.order.paymentStatus, 'paid');
  assert.ok(paid.body.order.paymentReference);

  const orderRow = await query('SELECT id, status, payment_reference FROM orders WHERE order_code = $1', [checkoutResult.body.order.orderCode]);
  assert.equal(orderRow.rows[0].status, 'paid');
  assert.ok(orderRow.rows[0].payment_reference);
  assert.ok(orderRow.rows[0].id);

  const adminDetail = await jsonFetch(`/admin/orders/${orderRow.rows[0].id}`, {
    headers: { cookie: adminCookie, origin: base }
  });
  assert.equal(adminDetail.response.status, 200, JSON.stringify(adminDetail.body));
  assert.match(adminDetail.text, new RegExp(checkoutResult.body.order.orderCode));
  assert.match(adminDetail.text, />paid</);

  const reservation = await query(
    `SELECT status FROM inventory_reservations WHERE order_id = (SELECT id FROM orders WHERE order_code = $1) LIMIT 1`,
    [checkoutResult.body.order.orderCode]
  );
  assert.equal(reservation.rows[0].status, 'committed');

  const raw = JSON.stringify({
    id: 'duplicate-test-event',
    type: 'payment.succeeded',
    data: {
      orderCode: checkoutResult.body.order.orderCode,
      transactionId: 'TXN-DUPLICATE',
      status: 'paid'
    }
  });
  const signature = signPayload(raw);
  const headers = {
    origin: base,
    'content-type': 'application/json',
    'idempotency-key': 'duplicate-test-event',
    'x-signature': signature
  };
  const firstWebhook = await jsonFetch('/webhooks/payments/mock', { method: 'POST', headers, body: raw });
  const secondWebhook = await jsonFetch('/webhooks/payments/mock', { method: 'POST', headers, body: raw });
  assert.equal(firstWebhook.response.status, 200);
  assert.equal(secondWebhook.response.status, 200);
  assert.equal(secondWebhook.body.duplicate, true);

  const orderPage = await jsonFetch(`/orders/${encodeURIComponent(checkoutResult.body.order.orderCode)}?token=${encodeURIComponent(token)}`);
  assert.equal(orderPage.response.status, 200);
  assert.match(orderPage.text, /Dibayar/);
});

test('pembayaran gagal mengembalikan stok', async () => {
  const product = await query(
    `SELECT v.id, v.stock_quantity FROM product_variants v
     WHERE v.sku = 'KL-LIN-M-NUNNY' LIMIT 1`
  );
  const variantId = product.rows[0].id;
  const before = Number(product.rows[0].stock_quantity);

  const waiting = await enterWaiting();
  const created = await checkout(variantId, 1, waiting.token);
  assert.equal(created.response.status, 201);
  assert.equal(await stockForSku('KL-LIN-M-NUNNY'), before - 1);

  const token = new URL(created.body.orderUrl, base).searchParams.get('token');
  const failed = await mockPayment(created.body.order.orderCode, token, 'failed');
  assert.equal(failed.response.status, 200);
  assert.equal(failed.body.order.status, 'cancelled');
  assert.equal(failed.body.order.paymentStatus, 'failed');
  assert.equal(await stockForSku('KL-LIN-M-NUNNY'), before);
});

test('tempoh reseviasi stok mengembalikan stok dan membatalkan pesanan', async () => {
  const sku = 'BM-MUS-S-NEROLI';
  const product = await query('SELECT id, stock_quantity FROM product_variants WHERE sku = $1 LIMIT 1', [sku]);
  const variantId = product.rows[0].id;
  const before = Number(product.rows[0].stock_quantity);

  const waiting = await enterWaiting();
  const created = await checkout(variantId, 1, waiting.token);
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  assert.equal(await stockForSku(sku), before - 1);

  const orderCode = created.body.order.orderCode;
  await query(
    `UPDATE inventory_reservations r
     SET expires_at = now() - interval '1 minute'
     FROM orders o
     WHERE r.order_id = o.id AND o.order_code = $1 AND r.status = 'held'`,
    [orderCode]
  );

  const result = await expireInventoryAndOrders();
  assert.ok(result.expiredReservations >= 1);
  assert.equal(await stockForSku(sku), before);

  const order = await query('SELECT status, payment_status FROM orders WHERE order_code = $1 LIMIT 1', [orderCode]);
  assert.equal(order.rows[0].status, 'cancelled');
  assert.equal(order.rows[0].payment_status, 'failed');

  const reservation = await query(
    `SELECT status FROM inventory_reservations
     WHERE order_id = (SELECT id FROM orders WHERE order_code = $1) LIMIT 1`,
    [orderCode]
  );
  assert.equal(reservation.rows[0].status, 'expired');
});

test('overselling dicek dengan semakan stok atomik', async () => {
  const sku = 'BM-MUS-XL-NEROLI';
  await query('UPDATE product_variants SET stock_quantity = 1 WHERE sku = $1', [sku]);

  const product = await query('SELECT id FROM product_variants WHERE sku = $1 LIMIT 1', [sku]);
  const variantId = product.rows[0].id;

  const waiting1 = await enterWaiting();
  const waiting2 = await enterWaiting();
  await admitWaitingRoom();

  const [first, second] = await Promise.all([
    checkout(variantId, 1, waiting1.token),
    checkout(variantId, 1, waiting2.token)
  ]);

  assert.deepEqual([first.response.status, second.response.status].sort(), [201, 409]);
  assert.equal(await stockForSku(sku), 0);
  assert.equal(first.body.order?.status ?? second.body.order?.status, 'pending_payment');

  await query('UPDATE product_variants SET stock_quantity = 10 WHERE sku = $1', [sku]);
});

test('signature webhook tidak sah ditolak dan CSV boleh dieksport', async () => {
  const invalid = await jsonFetch('/webhooks/payments/mock', {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json', 'x-signature': 'bad' },
    body: JSON.stringify({ id: 'bad', data: { status: 'paid' } })
  });
  assert.equal(invalid.response.status, 401);

  await loginAdmin();
  const csv = await jsonFetch('/admin/orders/export.csv?limit=10', {
    headers: { cookie: adminCookie, origin: base }
  });
  assert.equal(csv.response.status, 200);
  assert.match(csv.response.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /order_code/);
});