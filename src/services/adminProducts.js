import { query, transaction } from '../db.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';

const CATEGORIES = new Set(['baju_melayu', 'kurung', 'sedondon']);
const FULFILLMENT_MODES = new Set(['ready', 'pre_order']);

function list(value) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (value === undefined || value === null || value === '') return [];
  return [String(value)];
}

function listField(body, name) {
  return list(body[`${name}[]`] ?? body[name]);
}

function asBoolean(value) {
  return value === true || value === '1' || value === 'true' || value === 'on';
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function parseImageUrls(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  const raw = String(value || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    // Treat as newline-separated URLs.
  }
  return raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

function parseSizeChart(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const raw = String(value || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Size chart must be a JSON object.');
    }
    return parsed;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('Carta saiz mesti JSON objek yang sah, contoh {"S":"Peft 34 cm"}.');
  }
}

function parseNumber(value, field, { required = false, min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new ValidationError(`${field} diperlukan.`);
    return 0;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new ValidationError(`${field} mesti nombor.`);
  if (integer && !Number.isInteger(numeric)) throw new ValidationError(`${field} mesti integer.`);
  if (numeric < min || numeric > max) {
    throw new ValidationError(`${field} mesti antara ${min} dan ${max}.`);
  }
  return numeric;
}

function parseProductForm(body) {
  const name = String(body.name || '').trim();
  const slugInput = String(body.slug || '').trim();
  if (name.length < 2) throw new ValidationError('Nama produk mesti 2+ aksara.');

  const category = String(body.category || '');
  if (!CATEGORIES.has(category)) throw new ValidationError('Kategori tidak sah.');

  const fulfillmentMode = String(body.fulfillment_mode || 'ready');
  if (!FULFILLMENT_MODES.has(fulfillmentMode)) throw new ValidationError('Mod penghantaran tidak sah.');

  const imageUrls = parseImageUrls(body.image_urls);
  if (imageUrls.length > 8) throw new ValidationError('Maksimum 8 gambar produk.');

  const sizeChart = parseSizeChart(body.size_chart);

  const variantIds = listField(body, 'variant_id');
  const skus = listField(body, 'variant_sku');
  const sizes = listField(body, 'variant_size');
  const colors = listField(body, 'variant_color');
  const prices = listField(body, 'variant_price');
  const stocks = listField(body, 'variant_stock');
  const weights = listField(body, 'variant_weight');
  const actives = listField(body, 'variant_active');
  const familyIndexes = listField(body, 'variant_family');
  const deletions = listField(body, 'variant_delete');

  if (skus.length === 0) throw new ValidationError('Sila tambah sekurang-kurangnya satu varian.');

  const variants = [];
  const deletedVariantIds = new Set();
  const seenSkus = new Set();
  const seenVariantKeys = new Set();

  skus.forEach((skuValue, index) => {
    const sku = skuValue.trim();
    if (!sku) {
      if (variantIds[index]) throw new ValidationError(`SKU varian ${index + 1} diperlukan.`);
      return;
    }
    if (seenSkus.has(sku.toLowerCase())) throw new ValidationError(`SKU berulang: ${sku}`);
    seenSkus.add(sku.toLowerCase());

    const id = variantIds[index] ? String(variantIds[index]).trim() : null;
    if (id && deletions.includes(id)) {
      deletedVariantIds.add(id);
      return;
    }

    const size = String(sizes[index] || '').trim();
    const color = String(colors[index] || '').trim();
    if (!size || !color) throw new ValidationError(`Saiz dan warna varian ${index + 1} diperlukan.`);

    const key = `${size}\u0000${color}`.toLowerCase();
    if (seenVariantKeys.has(key)) throw new ValidationError(`Saiz/warna berulang untuk varian ${index + 1}.`);
    seenVariantKeys.add(key);

    const price = parseNumber(prices[index], `Harga varian ${index + 1}`, { min: 0 });
    const stock = parseNumber(stocks[index], `Stok varian ${index + 1}`, { min: 0, integer: true });
    const weight = parseNumber(weights[index], `Berat varian ${index + 1}`, { min: 0, integer: true });
    const active = actives[index] !== '0';
    const isFamilySet = familyIndexes.includes(String(index));

    variants.push({ id, sku, size, color, price, stock, weight, active, isFamilySet });
  });

  if (variants.length === 0) throw new ValidationError('Tiada varian valid untuk simpan.');

  const price = parseNumber(body.price, 'Harga produk', { min: 0 });
  const leadDays = parseNumber(body.pre_order_lead_days, 'Hari pre-order', { min: 0, integer: true });
  const threshold = parseNumber(body.low_stock_threshold, 'Pengguliran stok rendah', { min: 0, integer: true });

  const slugBase = slugify(slugInput || name) || 'produk';
  const values = {
    name,
    category,
    description: String(body.description || '').trim(),
    story: String(body.story || '').trim(),
    price,
    imageUrls,
    sizeChart,
    fulfillmentMode,
    leadDays,
    threshold,
    isActive: body.is_active === '0' ? false : true,
    slugBase,
    variants,
    deletedVariantIds: [...deletedVariantIds]
  };

  return values;
}

async function ensureUniqueSlug(client, base, excludeId = null) {
  const cleanBase = slugify(base) || 'produk';
  const candidates = [cleanBase, `${cleanBase}-2`, `${cleanBase}-3`, `${cleanBase}-4`];
  for (const candidate of candidates) {
    const result = await client.query(
      `SELECT id FROM products WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1`,
      [candidate, excludeId]
    );
    if (result.rows.length === 0) return candidate;
  }
  const suffix = Date.now().toString(36);
  return `${cleanBase}-${suffix}`;
}

async function insertVariants(client, productId, variants) {
  for (const variant of variants) {
    await client.query(
      `INSERT INTO product_variants
        (product_id, sku, size, color, price, stock_quantity, weight_grams, is_family_set, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        productId,
        variant.sku,
        variant.size,
        variant.color,
        variant.price.toFixed(2),
        variant.stock,
        variant.weight,
        variant.isFamilySet,
        variant.active
      ]
    );
  }
}

async function updateVariants(client, productId, variants) {
  for (const variant of variants) {
    if (!variant.id) {
      await insertVariants(client, productId, [variant]);
      continue;
    }
    try {
      await client.query(
        `UPDATE product_variants
         SET sku = $2, size = $3, color = $4, price = $5, stock_quantity = $6,
             weight_grams = $7, is_family_set = $8, is_active = $9, updated_at = now()
         WHERE id = $1 AND product_id = $10`,
        [
          variant.id,
          variant.sku,
          variant.size,
          variant.color,
          variant.price.toFixed(2),
          variant.stock,
          variant.weight,
          variant.isFamilySet,
          variant.active,
          productId
        ]
      );
    } catch (error) {
      if (error.code === '23505') throw new ValidationError('SKU atau kombinasi saiz/warna berulang.');
      throw error;
    }
  }
}

export async function createProduct(values) {
  return transaction(async (client) => {
    const slug = await ensureUniqueSlug(client, values.slugBase);
    const productResult = await client.query(
      `INSERT INTO products
        (slug, name, category, description, story, price, image_urls, size_chart,
         fulfillment_mode, pre_order_lead_days, low_stock_threshold, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id`,
      [
        slug,
        values.name,
        values.category,
        values.description,
        values.story,
        values.price.toFixed(2),
        values.imageUrls,
        values.sizeChart,
        values.fulfillmentMode,
        values.leadDays,
        values.threshold,
        values.isActive
      ]
    );

    const productId = productResult.rows[0].id;
    await insertVariants(client, productId, values.variants);
    return productId;
  });
}

export async function updateProduct(productId, values) {
  return transaction(async (client) => {
    const product = (await client.query('SELECT * FROM products WHERE id = $1 FOR UPDATE', [productId])).rows[0];
    if (!product) throw new NotFoundError('Produk tidak dijumpai.');

    const slug = await ensureUniqueSlug(client, values.slugBase, productId);
    await client.query(
      `UPDATE products
       SET slug = $2, name = $3, category = $4, description = $5, story = $6, price = $7,
           image_urls = $8, size_chart = $9, fulfillment_mode = $10, pre_order_lead_days = $11,
           low_stock_threshold = $12, is_active = $13, updated_at = now()
       WHERE id = $1`,
      [
        productId,
        slug,
        values.name,
        values.category,
        values.description,
        values.story,
        values.price.toFixed(2),
        values.imageUrls,
        values.sizeChart,
        values.fulfillmentMode,
        values.leadDays,
        values.threshold,
        values.isActive
      ]
    );

    const deletions = values.deletedVariantIds || [];
    for (const variantId of deletions) {
      try {
        await client.query('DELETE FROM product_variants WHERE id = $1 AND product_id = $2', [variantId, productId]);
      } catch (error) {
        if (error.code === '23503') {
          throw new AppError('Varian ini ada dalam pesanan dan tidak boleh dipadamkan. Arkibkan produk dan biarkan varian itu.', 409, 'VARIANT_IN_USE');
        }
        throw error;
      }
    }

    const activeVariants = values.variants;
    await updateVariants(client, productId, activeVariants);

    const activeCount = await client.query(
      'SELECT COUNT(*)::int AS count FROM product_variants WHERE product_id = $1 AND is_active = true',
      [productId]
    );
    if (activeCount.rows[0].count === 0) {
      throw new ValidationError('Sila kekalkan sekurang-kurangnya satu varian aktif.');
    }

    return { ok: true };
  });
}

export async function deleteProduct(productId) {
  const { rows } = await query(
    `SELECT COUNT(*)::int AS count
     FROM order_items oi
     JOIN product_variants v ON v.id = oi.variant_id
     WHERE v.product_id = $1`,
    [productId]
  );

  if (rows[0].count > 0) {
    await query('UPDATE products SET is_active = false, updated_at = now() WHERE id = $1', [productId]);
    return { archived: true };
  }

  await query('DELETE FROM products WHERE id = $1', [productId]);
  return { archived: false };
}

export function parseProductFormOrThrow(body) {
  return parseProductForm(body);
}

export { CATEGORIES };