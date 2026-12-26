import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { query } from '../db.js';
import {
  ADMIN_COOKIE,
  clearAdminCookie,
  createAdminSession,
  destroyAdminSession,
  findAdminByEmail,
  getAdminSession,
  parseCookies,
  safeNextPath,
  setAdminCookie,
  verifyPassword
} from '../auth.js';
import { requireAdmin } from '../auth.js';
import { listProductsForAdmin, getProductAdminById } from '../services/catalog.js';
import {
  createProduct,
  deleteProduct,
  parseProductFormOrThrow,
  updateProduct
} from '../services/adminProducts.js';
import { adminCancelOrder, adminRefundOrder, getAdminOrderById } from '../services/orders.js';
import { toCsv } from '../utils/csv.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { normalizeEmail } from '../utils/validate.js';

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percubaan log masuk. Sila cuba kemudian.' }
});

const UPLOAD_DIR = path.join(process.cwd(), 'public', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const extension = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
      'image/gif': '.gif'
    }[file.mimetype] || '.img';
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${extension}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) return cb(null, true);
    cb(new AppError('Jenis fail bukan imej yang disokong.', 400, 'UNSUPPORTED_FILE'));
  }
});

function flashParams(prefix, message) {
  return `${prefix}=${encodeURIComponent(message)}`;
}

function parseFilters(queryValues) {
  const status = String(queryValues.status || 'all');
  const paymentStatus = String(queryValues.payment_status || 'all');
  const q = String(queryValues.q || '').trim();
  const from = String(queryValues.from || '').trim();
  const to = String(queryValues.to || '').trim();
  const page = Math.max(1, Number(queryValues.page) || 1);
  const limit = Math.min(100, Math.max(10, Number(queryValues.limit) || 50));

  const where = [];
  const params = [];
  if (status !== 'all') {
    params.push(status);
    where.push(`o.status = $${params.length}`);
  }
  if (paymentStatus !== 'all') {
    params.push(paymentStatus);
    where.push(`o.payment_status = $${params.length}`);
  }
  if (q) {
    params.push(`%${q}%`);
    where.push(`(o.order_code ILIKE $${params.length} OR o.customer_name ILIKE $${params.length} OR o.email ILIKE $${params.length})`);
  }
  if (from) {
    params.push(`${from}T00:00:00Z`);
    where.push(`o.created_at >= $${params.length}`);
  }
  if (to) {
    params.push(`${to}T23:59:59Z`);
    where.push(`o.created_at <= $${params.length}`);
  }

  return { where, params, status, paymentStatus, q, from, to, page, limit };
}

async function loadOrders(filters) {
  const whereClause = filters.where.length > 0 ? `WHERE ${filters.where.join(' AND ')}` : '';
  const offset = (filters.page - 1) * filters.limit;

  const countResult = await query(
    `SELECT COUNT(*)::int AS count FROM orders o ${whereClause}`,
    filters.params
  );

  const rowsResult = await query(
    `SELECT o.*,
            (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
     FROM orders o
     ${whereClause}
     ORDER BY o.created_at DESC
     LIMIT $${filters.params.length + 1} OFFSET $${filters.params.length + 2}`,
    [...filters.params, filters.limit, offset]
  );

  return { total: countResult.rows[0].count, orders: rowsResult.rows };
}

function orderCsvRow(order) {
  return {
    order_code: order.order_code,
    created_at: new Date(order.created_at).toISOString(),
    customer_name: order.customer_name,
    email: order.email,
    phone: order.phone,
    address: `${order.address_line1}, ${order.address_line2}, ${order.city}, ${order.postcode}, ${order.state}`,
    shipping_zone: order.shipping_zone,
    item_count: order.item_count,
    subtotal: Number(order.subtotal).toFixed(2),
    shipping_fee: Number(order.shipping_fee).toFixed(2),
    discount_amount: Number(order.discount_amount).toFixed(2),
    total: Number(order.total).toFixed(2),
    discount_code: order.discount_code || '',
    status: order.status,
    payment_status: order.payment_status,
    payment_provider: order.payment_provider || '',
    payment_reference: order.payment_reference || '',
    failure_reason: order.failure_reason || ''
  };
}

router.get('/login', async (req, res, next) => {
  try {
    const session = await getAdminSession(req);
    if (session) return res.redirect('/admin');
    return res.render('admin/login', {
      title: 'Log masuk admin · Raya Drop',
      error: typeof req.query.error === 'string' ? req.query.error : null,
      next: safeNextPath(req.query.next, '/admin')
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const next = safeNextPath(req.body.next || req.query.next, '/admin');

    if (!email || !password) {
      return res.redirect(`/admin/login?error=${encodeURIComponent('Email dan kata laluan diperlukan.')}&next=${encodeURIComponent(next)}`);
    }

    const admin = await findAdminByEmail(email);
    const valid = admin && admin.role === 'admin' ? await verifyPassword(password, admin.password_hash) : false;

    if (!valid) {
      return res.redirect(`/admin/login?error=${encodeURIComponent('Email atau kata laluan tidak sah.')}&next=${encodeURIComponent(next)}`);
    }

    const session = await createAdminSession(admin.id, req.get('user-agent'));
    setAdminCookie(res, session.token);
    return res.redirect(next);
  } catch (error) {
    return next(error);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    await destroyAdminSession(cookies[ADMIN_COOKIE]);
    clearAdminCookie(res);
    return res.redirect('/admin/login');
  } catch (error) {
    return next(error);
  }
});

router.get('/', requireAdmin, async (req, res, next) => {
  try {
    const [productStats, variantStats, orderStats, recentOrders, waiting, settings] = await Promise.all([
      query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active FROM products`),
      query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE is_active AND stock_quantity <= low_stock_threshold)::int AS low_stock
         FROM product_variants`
      ),
      query(
        `SELECT COUNT(*) FILTER (WHERE status = 'pending_payment')::int AS pending,
                COUNT(*) FILTER (WHERE status = 'paid')::int AS paid,
                COUNT(*) FILTER (WHERE status = 'refund_pending')::int AS refund_pending,
                COALESCE(SUM(total) FILTER (WHERE status = 'paid'), 0)::text AS revenue
         FROM orders`
      ),
      query(
        `SELECT order_code, status, payment_status, total, customer_name, created_at
         FROM orders ORDER BY created_at DESC LIMIT 8`
      ),
      query(`SELECT COUNT(*)::int AS count FROM waiting_room_entries WHERE status = 'waiting'`),
      query('SELECT * FROM store_settings WHERE id = 1 LIMIT 1')
    ]);

    return res.render('admin/dashboard', {
      title: 'Dashboard · Raya Drop Admin',
      productStats: productStats.rows[0],
      variantStats: variantStats.rows[0],
      orderStats: orderStats.rows[0],
      recentOrders: recentOrders.rows,
      waitingCount: waiting.rows[0].count,
      settings: settings.rows[0],
      msg: typeof req.query.msg === 'string' ? req.query.msg : null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/products', requireAdmin, async (req, res, next) => {
  try {
    const products = await listProductsForAdmin({
      search: String(req.query.q || ''),
      category: String(req.query.category || 'all'),
      active: String(req.query.active || 'all')
    });
    return res.render('admin/products', {
      title: 'Produk · Raya Drop Admin',
      products,
      filters: {
        q: String(req.query.q || ''),
        category: String(req.query.category || 'all'),
        active: String(req.query.active || 'all')
      },
      msg: typeof req.query.msg === 'string' ? req.query.msg : null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/products/new', requireAdmin, (req, res) => {
  res.render('admin/product-form', {
    title: 'Produk baru · Raya Drop Admin',
    product: null,
    formValues: null,
    msg: null,
    error: typeof req.query.error === 'string' ? req.query.error : null
  });
});

router.post('/products', requireAdmin, async (req, res, next) => {
  try {
    const values = parseProductFormOrThrow(req.body);
    await createProduct(values);
    return res.redirect(`/admin/products?msg=${encodeURIComponent('Produk dan varian dicipta.')}`);
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AppError) {
      return res.redirect(`/admin/products/new?error=${encodeURIComponent(error.message)}`);
    }
    return next(error);
  }
});

router.get('/products/:id/edit', requireAdmin, async (req, res, next) => {
  try {
    const product = await getProductAdminById(req.params.id);
    if (!product) throw new NotFoundError('Produk tidak dijumpai.');
    return res.render('admin/product-form', {
      title: `Edit ${product.name} · Raya Drop Admin`,
      product,
      formValues: null,
      msg: null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/products/:id', requireAdmin, async (req, res, next) => {
  try {
    const values = parseProductFormOrThrow(req.body);
    await updateProduct(req.params.id, values);
    return res.redirect(`/admin/products?msg=${encodeURIComponent('Produk dikemas kini.')}`);
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AppError) {
      return res.redirect(`/admin/products/${req.params.id}/edit?error=${encodeURIComponent(error.message)}`);
    }
    return next(error);
  }
});

router.post('/products/:id/delete', requireAdmin, async (req, res, next) => {
  try {
    const result = await deleteProduct(req.params.id);
    if (result.archived) {
      return res.redirect(`/admin/products?msg=${encodeURIComponent('Produk diarkibkan karena ada pesanan lama.')}`);
    }
    return res.redirect(`/admin/products?msg=${encodeURIComponent('Produk dipadamkan.')}`);
  } catch (error) {
    return next(error);
  }
});

router.post('/uploads', requireAdmin, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) throw new ValidationError('Tiada fail imej dihantar.');
    if (!/^image\/(jpeg|png|webp|gif)$/.test(req.file.mimetype)) {
      throw new ValidationError('Jenis fail imej tidak disokong.');
    }
    return res.json({ url: `/uploads/${req.file.filename}` });
  } catch (error) {
    if (error instanceof multer.MulterError) {
      return res.status(400).json({ error: 'Fail imej terlalu besar atau terlalu banyak.' });
    }
    return next(error);
  }
});

router.get('/orders', requireAdmin, async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    const { total, orders } = await loadOrders(filters);
    const pages = Math.max(1, Math.ceil(total / filters.limit));

    return res.render('admin/orders', {
      title: 'Pesanan · Raya Drop Admin',
      orders: orders.map((order) => ({
        ...order,
        total: Number(order.total),
        subtotal: Number(order.subtotal),
        shipping_fee: Number(order.shipping_fee),
        discount_amount: Number(order.discount_amount)
      })),
      filters,
      total,
      page: filters.page,
      pages,
      msg: typeof req.query.msg === 'string' ? req.query.msg : null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/orders/export.csv', requireAdmin, async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    const { orders } = await loadOrders({ ...filters, limit: 10000, page: 1 });
    const csv = `\uFEFF${toCsv(orders.map(orderCsvRow))}`;
    const filename = `raya-drop-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  } catch (error) {
    return next(error);
  }
});

router.get('/orders/:id', requireAdmin, async (req, res, next) => {
  try {
    const order = await getAdminOrderById(req.params.id);
    if (!order) throw new NotFoundError('Pesanan tidak dijumpai.');
    return res.render('admin/order-detail', {
      title: `${order.order_code} · Raya Drop Admin`,
      order,
      msg: typeof req.query.msg === 'string' ? req.query.msg : null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/orders/:id/status', requireAdmin, async (req, res, next) => {
  try {
    const orderId = req.params.id;
    const action = String(req.body.action || '');
    const reason = String(req.body.reason || '').trim() || 'Tindakan oleh admin';

    if (action === 'cancel') await adminCancelOrder(orderId, reason);
    else if (action === 'refund') await adminRefundOrder(orderId, reason);
    else throw new ValidationError('Tindakan tidak sah.');

    return res.redirect(`/admin/orders/${orderId}?msg=${encodeURIComponent('Tindakan disimpan.')}`);
  } catch (error) {
    if (error instanceof AppError) {
      return res.redirect(`/admin/orders/${req.params.id}?error=${encodeURIComponent(error.message)}`);
    }
    return next(error);
  }
});

router.get('/settings', requireAdmin, async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM store_settings WHERE id = 1 LIMIT 1');
    return res.render('admin/settings', {
      title: 'Seting drop · Raya Drop Admin',
      settings: result.rows[0],
      msg: typeof req.query.msg === 'string' ? req.query.msg : null,
      error: typeof req.query.error === 'string' ? req.query.error : null
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/settings', requireAdmin, async (req, res, next) => {
  try {
    const salesOpen = req.body.sales_open === '1' || req.body.sales_open === 'true';
    const waitingEnabled = req.body.waiting_room_enabled === '1' || req.body.waiting_room_enabled === 'true';
    const launchAt = new Date(String(req.body.launch_at || ''));
    if (Number.isNaN(launchAt.getTime())) throw new ValidationError('Waktu pelancaran tidak sah.');

    const paymentHoldMinutes = Math.min(240, Math.max(1, Number(req.body.payment_hold_minutes) || 15));
    const maxItemsPerOrder = Math.min(200, Math.max(1, Number(req.body.max_items_per_order) || 20));
    const maxQuantityPerVariant = Math.min(100, Math.max(1, Number(req.body.max_quantity_per_variant) || 5));
    const waitingCapacity = Math.min(1000, Math.max(1, Number(req.body.waiting_capacity) || 3));
    const waitingIntervalMs = Math.min(60_000, Math.max(500, Number(req.body.waiting_interval_ms) || 2000));

    await query(
      `UPDATE store_settings
       SET sales_open = $2, launch_at = $3, payment_hold_minutes = $4,
           max_items_per_order = $5, max_quantity_per_variant = $6,
           waiting_room_enabled = $7, waiting_capacity = $8, waiting_interval_ms = $9,
           updated_at = now()
       WHERE id = 1`,
      [
        salesOpen,
        launchAt,
        paymentHoldMinutes,
        maxItemsPerOrder,
        maxQuantityPerVariant,
        waitingEnabled,
        waitingCapacity,
        waitingIntervalMs
      ]
    );

    return res.redirect('/admin/settings?msg=' + encodeURIComponent('Seting drop dikemas kini.'));
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AppError) {
      return res.redirect(`/admin/settings?error=${encodeURIComponent(error.message)}`);
    }
    return next(error);
  }
});

export default router;