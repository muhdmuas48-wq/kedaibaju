import express from 'express';
import { config } from '../config.js';
import { query, healthCheck } from '../db.js';
import { getProductBySlug, listActiveProducts } from '../services/catalog.js';
import { getOrderForAccess } from '../services/orders.js';

const router = express.Router();

async function getStoreSettings() {
  const result = await query(
    `SELECT sales_open, launch_at, waiting_room_enabled, payment_hold_minutes,
            max_items_per_order, max_quantity_per_variant
     FROM store_settings WHERE id = 1 LIMIT 1`
  );
  return result.rows[0];
}

async function renderCatalog(req, res, title = 'Drop Raya') {
  const [settings, products] = await Promise.all([
    getStoreSettings(),
    listActiveProducts({
      category: req.query.category || 'all',
      search: req.query.q || ''
    })
  ]);

  return res.render('index', {
    title,
    products,
    settings,
    activeCategory: req.query.category || 'all',
    search: req.query.q || ''
  });
}

router.get('/', (req, res, next) => {
  renderCatalog(req, res, 'Drop Raya').catch(next);
});

router.get('/katalog', (req, res, next) => {
  renderCatalog(req, res, 'Katalog').catch(next);
});

router.get('/products/:slug', async (req, res, next) => {
  try {
    const product = await getProductBySlug(req.params.slug);
    if (!product) {
      return res.status(404).render('404', {
        title: 'Produk tidak dijumpai',
        message: 'Produk ini tiada dalam katalog atau telah dihentikan.'
      });
    }

    const relatedAll = await listActiveProducts({ category: product.category, limit: 5 });
    const related = relatedAll.filter((item) => item.id !== product.id).slice(0, 4);

    return res.render('product', {
      title: `${product.name} · Raya Drop`,
      product,
      related
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/cart', (req, res) => {
  res.render('cart', { title: 'Keranjang · Raya Drop' });
});

router.get('/checkout', async (req, res, next) => {
  try {
    const settings = await getStoreSettings();
    return res.render('checkout', {
      title: 'Checkout · Raya Drop',
      settings,
      token: typeof req.query.token === 'string' ? req.query.token : ''
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/waiting', (req, res) => {
  res.render('waiting', { title: 'Ruang Tunggu · Raya Drop' });
});

router.get('/payments/mock/:code', async (req, res, next) => {
  try {
    const order = await getOrderForAccess(req.params.code, String(req.query.token || ''));
    if (!order) {
      return res.status(404).render('404', {
        title: 'Pesanan tidak dijumpai',
        message: 'Pautan pesanan tidak sah atau telah ditamatkan.'
      });
    }
    if (order.status !== 'pending_payment') {
      return res.redirect(`/orders/${encodeURIComponent(order.orderCode)}?token=${encodeURIComponent(req.query.token)}`);
    }
    return res.render('mock-pay', {
      title: 'Simulasikan FPX · Raya Drop',
      order,
      token: String(req.query.token || '')
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/orders/:code', async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    const order = await getOrderForAccess(req.params.code, token);
    if (!order) {
      return res.status(404).render('404', {
        title: 'Resit tidak dijumpai',
        message: 'ID pesanan atau pautan akses tidak sah.'
      });
    }
    return res.render('order', {
      title: `${order.orderCode} · Raya Drop`,
      order,
      token,
      canPoll: order.status === 'pending_payment'
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/healthz', async (req, res, next) => {
  try {
    await healthCheck();
    return res.json({ ok: true, uptime: process.uptime() });
  } catch (error) {
    return res.status(503).json({ ok: false, error: 'Database unavailable' });
  }
});

export default router;