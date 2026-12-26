import bcrypt from 'bcryptjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, assertConfig } from '../src/config.js';
import { query, transaction } from '../src/db.js';

const demoProducts = [
  {
    slug: 'baju-melayu-musafir',
    name: 'Baju Melayu Musafir',
    category: 'baju_melayu',
    description:
      'Baju Melayu bersatukurung dengan kain semanggi lembut, dada kancing, dan sudu panjang. Sediakan untuk kekad berlainan tanpa mengorbankan kenyamanan.',
    story:
      'Setiap helai kain dipilih untuk kualiti jahitan dan warna yang kekal mewah merentas waktu panas Raya.',
    price: 189.0,
    image_urls: [
      '/images/baju-melayu-1.svg',
      '/images/baju-melayu-2.svg',
      '/images/baju-melayu-3.svg'
    ],
    size_chart: {
      S: 'Peft 34 cm / Lingkar 96 cm',
      M: 'Peft 36 cm / Lingkar 100 cm',
      L: 'Peft 39 cm / Lingkar 105 cm',
      XL: 'Peft 42 cm / Lingkar 110 cm'
    },
    fulfillment_mode: 'ready',
    pre_order_lead_days: 0,
    low_stock_threshold: 5,
    variants: [
      { sku: 'BM-MUS-S-NEROLI', size: 'S', color: 'Neroli', price: 189, stock_quantity: 18, weight_grams: 600 },
      { sku: 'BM-MUS-M-NEROLI', size: 'M', color: 'Neroli', price: 189, stock_quantity: 24, weight_grams: 650 },
      { sku: 'BM-MUS-L-NEROLI', size: 'L', color: 'Neroli', price: 189, stock_quantity: 16, weight_grams: 700 },
      { sku: 'BM-MUS-XL-NEROLI', size: 'XL', color: 'Neroli', price: 189, stock_quantity: 10, weight_grams: 750 },
      { sku: 'BM-MUS-M-MIDNIGHT', size: 'M', color: 'Midnight', price: 189, stock_quantity: 14, weight_grams: 650 },
      { sku: 'BM-MUS-L-MIDNIGHT', size: 'L', color: 'Midnight', price: 189, stock_quantity: 12, weight_grams: 700 },
      { sku: 'BM-MUS-SET-KELUARGA', size: 'Set 4', color: 'Kemasan', price: 590, stock_quantity: 8, weight_grams: 2400, is_family_set: true }
    ]
  },
  {
    slug: 'kurung-linea',
    name: 'Kurung Linea',
    category: 'kurung',
    description:
      'Kurung panjang dengan siluet bersih dan kain rayon jepit. Sesuai untuk majlis rakyat dan hantaran keluarga.',
    story:
      'Rekaan minimalist yang mudah dipadankan dengan kasut dan selendang, untuk siapa yang suka ketenangan.',
    price: 240.0,
    image_urls: ['/images/kurung-1.svg', '/images/kurung-2.svg'],
    size_chart: {
      S: 'Lingkar 84 cm / Panjang 118 cm',
      M: 'Lingkar 88 cm / Panjang 120 cm',
      L: 'Lingkar 92 cm / Panjang 122 cm',
      XL: 'Lingkar 96 cm / Panjang 124 cm'
    },
    fulfillment_mode: 'ready',
    pre_order_lead_days: 0,
    low_stock_threshold: 3,
    variants: [
      { sku: 'KL-LIN-S-NUNNY', size: 'S', color: 'Nunny', price: 240, stock_quantity: 12, weight_grams: 700 },
      { sku: 'KL-LIN-M-NUNNY', size: 'M', color: 'Nunny', price: 240, stock_quantity: 18, weight_grams: 750 },
      { sku: 'KL-LIN-L-NUNNY', size: 'L', color: 'Nunny', price: 240, stock_quantity: 10, weight_grams: 800 },
      { sku: 'KL-LIN-XL-NUNNY', size: 'XL', color: 'Nunny', price: 240, stock_quantity: 6, weight_grams: 850 },
      { sku: 'KL-LIN-M-INDIGO', size: 'M', color: 'Indigo', price: 240, stock_quantity: 9, weight_grams: 750 }
    ]
  },
  {
    slug: 'sedondon-tapis-ayu',
    name: 'Sedondon Tapis Ayu',
    category: 'sedondon',
    description:
      'Sedondon tangan dengan corak tapis halus dan bahan katun lembut. pilihan untuk kenduri besar dan ulang tahun keluarga.',
    story:
      'Setiap unit dilukis dan disorong secara manual, maka corak sedikit berbeza antara satu unit dan lain unit.',
    price: 320.0,
    image_urls: ['/images/sedondon-1.svg', '/images/sedondon-2.svg'],
    size_chart: {
      S: 'Peft 34 cm / Lingkar 98 cm',
      M: 'Peft 36 cm / Lingkar 102 cm',
      L: 'Peft 39 cm / Lingkar 108 cm',
      XL: 'Peft 42 cm / Lingkar 114 cm'
    },
    fulfillment_mode: 'pre_order',
    pre_order_lead_days: 14,
    low_stock_threshold: 3,
    variants: [
      { sku: 'SD-TAP-S-WOVEN', size: 'S', color: 'Woven', price: 320, stock_quantity: 4, weight_grams: 900 },
      { sku: 'SD-TAP-M-WOVEN', size: 'M', color: 'Woven', price: 320, stock_quantity: 6, weight_grams: 950 },
      { sku: 'SD-TAP-L-WOVEN', size: 'L', color: 'Woven', price: 320, stock_quantity: 3, weight_grams: 1000 },
      { sku: 'SD-TAP-XL-WOVEN', size: 'XL', color: 'Woven', price: 320, stock_quantity: 2, weight_grams: 1050 },
      { sku: 'SD-TAP-M-INDIGO', size: 'M', color: 'Indigo', price: 320, stock_quantity: 5, weight_grams: 950 }
    ]
  }
];

async function upsertAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || !password) {
    throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD before running the seed.\nExample: ADMIN_EMAIL=admin@raya.drop ADMIN_PASSWORD="..." npm run db:seed');
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [email]);
  if (existing.rows.length > 0) {
    await query('UPDATE users SET password_hash = $1, role = $2 WHERE id = $3', [passwordHash, 'admin', existing.rows[0].id]);
    console.log(`[seed] admin updated: ${email}`);
  } else {
    await query('INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)', [email, passwordHash, 'admin']);
    console.log(`[seed] admin created: ${email}`);
  }
}

async function seedDemo() {
  for (const product of demoProducts) {
    const inserted = await query(
      `INSERT INTO products (
        slug, name, category, description, story, price, image_urls, size_chart,
        fulfillment_mode, pre_order_lead_days, low_stock_threshold, is_active
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        category = EXCLUDED.category,
        description = EXCLUDED.description,
        story = EXCLUDED.story,
        price = EXCLUDED.price,
        image_urls = EXCLUDED.image_urls,
        size_chart = EXCLUDED.size_chart,
        fulfillment_mode = EXCLUDED.fulfillment_mode,
        pre_order_lead_days = EXCLUDED.pre_order_lead_days,
        low_stock_threshold = EXCLUDED.low_stock_threshold,
        is_active = true,
        updated_at = now()
      RETURNING id`,
      [
        product.slug,
        product.name,
        product.category,
        product.description,
        product.story,
        product.price,
        product.image_urls,
        product.size_chart,
        product.fulfillment_mode,
        product.pre_order_lead_days,
        product.low_stock_threshold
      ]
    );
    const productId = inserted.rows[0].id;

    for (const variant of product.variants) {
      await query(
        `INSERT INTO product_variants (
          product_id, sku, size, color, price, stock_quantity, weight_grams, low_stock_threshold, is_family_set, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)
        ON CONFLICT (sku) DO UPDATE SET
          product_id = EXCLUDED.product_id,
          size = EXCLUDED.size,
          color = EXCLUDED.color,
          price = EXCLUDED.price,
          weight_grams = EXCLUDED.weight_grams,
          low_stock_threshold = EXCLUDED.low_stock_threshold,
          is_family_set = EXCLUDED.is_family_set,
          is_active = true`,
        [
          productId,
          variant.sku,
          variant.size,
          variant.color,
          variant.price,
          variant.stock_quantity,
          variant.weight_grams,
          product.low_stock_threshold,
          Boolean(variant.is_family_set)
        ]
      );
    }
  }
  console.log('[seed] demo products upserted');
}

export async function seedDatabase() {
  await upsertAdmin();

  const { rows } = await query('SELECT COUNT(*)::int AS count FROM products');
  const reset = process.env.RESET_DEMO === 'true';
  if (process.env.SEED_DEMO === 'false') {
    console.log('[seed] demo data skipped (SEED_DEMO=false)');
  } else if (reset) {
    const { rows: orderCount } = await query('SELECT COUNT(*)::int AS count FROM orders');
    if (orderCount[0].count > 0) {
      throw new Error('RESET_DEMO=true refuses to run because orders already exist. Archive or remove them manually first.');
    }
    await query(`DELETE FROM products WHERE slug IN ('baju-melayu-musafir','kurung-linea','sedondon-tapis-ayu')`);
    await seedDemo();
  } else if (rows[0].count === 0) {
    await seedDemo();
  } else {
    console.log('[seed] products already exist; skipping demo seed (use RESET_DEMO=true only when no orders exist)');
  }

  await query(
    `INSERT INTO discount_codes (code, type, value, min_subtotal, max_uses, is_active)
     VALUES ('RAYA10', 'percent', 10, 100, 100, true)
     ON CONFLICT (code) DO NOTHING`
  );

  const settings = await query(
    `INSERT INTO store_settings (id, sales_open, launch_at, payment_hold_minutes, max_items_per_order, max_quantity_per_variant, waiting_room_enabled, waiting_capacity, waiting_interval_ms)
     VALUES (1, true, now() - interval '1 hour', 15, 20, 5, true, 3, 2000)
     ON CONFLICT (id) DO UPDATE SET
       sales_open = true,
       launch_at = EXCLUDED.launch_at,
       payment_hold_minutes = EXCLUDED.payment_hold_minutes,
       max_items_per_order = EXCLUDED.max_items_per_order,
       max_quantity_per_variant = EXCLUDED.max_quantity_per_variant,
       waiting_room_enabled = EXCLUDED.waiting_room_enabled,
       waiting_capacity = EXCLUDED.waiting_capacity,
       waiting_interval_ms = EXCLUDED.waiting_interval_ms`
  );
  if (settings.rows.length > 0) {
    console.log('[seed] default store settings created (drop open)');
  }

  console.log('[seed] done. Log in at /admin/login with the credentials above.');
  console.log(`[seed] admin: ${process.env.ADMIN_EMAIL}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  assertConfig();
  seedDatabase().catch((error) => {
    console.error('[seed] failed:', error.message);
    process.exit(1);
  });
}