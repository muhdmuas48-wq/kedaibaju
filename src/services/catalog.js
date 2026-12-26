import { query } from '../db.js';
import { ValidationError } from '../utils/errors.js';

const CATEGORY_LABELS = {
  baju_melayu: 'Baju Melayu',
  kurung: 'Kurung',
  sedondon: 'Sedondon'
};

export function categoryLabel(category) {
  return CATEGORY_LABELS[category] || category;
}

export function asArray(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function variantRowsWithProducts() {
  return `
    SELECT
      v.id, v.product_id, v.sku, v.size, v.color, v.price, v.stock_quantity,
      v.weight_grams, v.is_family_set, v.is_active, v.is_active AS variant_active,
      p.id AS product_id, p.slug AS product_slug, p.name AS product_name,
      p.category, p.image_urls, p.fulfillment_mode, p.pre_order_lead_days,
      p.low_stock_threshold AS product_low_stock_threshold, p.is_active AS product_active,
      p.description, p.story
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
  `;
}

export function computeStockStatus(product, variants) {
  const active = variants.filter((variant) => variant.is_active);
  if (active.length === 0) {
    return { stockStatus: 'sold_out', stockLabel: 'Sold Out', purchasable: false };
  }

  const stocks = active.map((variant) => Number(variant.stock_quantity));
  const threshold = Number(product.low_stock_threshold ?? 5);
  const minimum = Math.min(...stocks);

  if (minimum <= 0) {
    return { stockStatus: 'sold_out', stockLabel: 'Sold Out', purchasable: false };
  }
  if (minimum <= threshold) {
    return { stockStatus: 'low_stock', stockLabel: 'Low Stock', purchasable: true };
  }
  return { stockStatus: 'available', stockLabel: 'Available', purchasable: true };
}

export async function listActiveProducts({ category = 'all', search = '', limit = 48 } = {}) {
  const where = ['p.is_active = true'];
  const params = [];
  if (category && category !== 'all') {
    params.push(category);
    where.push(`p.category = $${params.length}`);
  }
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    where.push(`(p.name ILIKE $${params.length} OR p.description ILIKE $${params.length})`);
  }

  const productResult = await query(
    `SELECT p.id, p.slug, p.name, p.category, p.description, p.story, p.price,
            p.image_urls, p.fulfillment_mode, p.pre_order_lead_days,
            p.low_stock_threshold, p.is_active, p.created_at
     FROM products p
     WHERE ${where.join(' AND ')}
     ORDER BY p.created_at DESC
     LIMIT $${params.length + 1}`,
    [...params, Math.max(1, Math.min(200, Number(limit) || 48))]
  );

  const products = productResult.rows;
  if (products.length === 0) return [];

  const ids = products.map((product) => product.id);
  const variantResult = await query(
    `${variantRowsWithProducts()} WHERE v.product_id = ANY($1::uuid[]) ORDER BY v.id`,
    [ids]
  );

  const variantsByProduct = new Map();
  for (const variant of variantResult.rows) {
    if (!variantsByProduct.has(variant.product_id)) variantsByProduct.set(variant.product_id, []);
    variantsByProduct.get(variant.product_id).push(variant);
  }

  return products.map((product) => {
    const variants = (variantsByProduct.get(product.id) || []).filter((variant) => variant.is_active);
    const status = computeStockStatus(product, variants);
    const prices = variants.map((variant) => Number(variant.price));
    const price = prices.length > 0 ? Math.min(...prices) : Number(product.price);
    const images = asArray(product.image_urls);

    return {
      ...product,
      price,
      image: images[0] || '/images/raya-placeholder.svg',
      images,
      variants: variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        size: variant.size,
        color: variant.color,
        price: Number(variant.price),
        stockQuantity: Number(variant.stock_quantity),
        isFamilySet: Boolean(variant.is_family_set)
      })),
      stockStatus: status.stockStatus,
      stockLabel: status.stockLabel,
      purchasable: status.purchasable,
      categoryLabel: categoryLabel(product.category),
      fulfillmentLabel: product.fulfillment_mode === 'pre_order' ? 'Pre-Order' : 'Ready Stock',
      leadTimeLabel:
        product.fulfillment_mode === 'pre_order'
          ? `${product.pre_order_lead_days} hari`
          : 'Sedia hantar'
    };
  });
}

export async function getProductBySlug(slug) {
  const productResult = await query(
    `SELECT p.* FROM products p WHERE p.slug = $1 AND p.is_active = true LIMIT 1`,
    [String(slug)]
  );
  if (productResult.rows.length === 0) return null;
  const product = productResult.rows[0];

  const variantResult = await query(
    `${variantRowsWithProducts()} WHERE v.product_id = $1 ORDER BY v.is_family_set DESC, v.size, v.color`,
    [product.id]
  );

  const variants = variantResult.rows.map((variant) => ({
    ...variant,
    price: Number(variant.price),
    stockQuantity: Number(variant.stock_quantity),
    weightGrams: Number(variant.weight_grams),
    lowStockThreshold: Number(variant.low_stock_threshold)
  }));

  const activeVariants = variants.filter((variant) => variant.is_active);
  const status = computeStockStatus(product, activeVariants);
  const images = asArray(product.image_urls);

  return {
    ...product,
    price: activeVariants.length > 0
      ? Math.min(...activeVariants.map((variant) => Number(variant.price)))
      : Number(product.price),
    image_urls: images,
    images: images.length > 0 ? images : ['/images/raya-placeholder.svg'],
    size_chart: asArray(product.size_chart),
    variants,
    stockStatus: status.stockStatus,
    stockLabel: status.stockLabel,
    purchasable: status.purchasable,
    categoryLabel: categoryLabel(product.category),
    fulfillmentLabel: product.fulfillment_mode === 'pre_order' ? 'Pre-Order' : 'Ready Stock',
    leadTimeLabel:
      product.fulfillment_mode === 'pre_order'
        ? `${product.pre_order_lead_days} hari`
        : 'Sedia hantar'
  };
}

export async function listProductsForAdmin({ search = '', category = 'all', active = 'all' } = {}) {
  const where = [];
  const params = [];
  if (search) {
    params.push(`%${search}%`);
    where.push(`(p.name ILIKE $${params.length} OR p.slug ILIKE $${params.length})`);
  }
  if (category && category !== 'all') {
    params.push(category);
    where.push(`p.category = $${params.length}`);
  }
  if (active === 'active') where.push('p.is_active = true');
  if (active === 'archived') where.push('p.is_active = false');

  const result = await query(
    `SELECT p.*,
            COUNT(v.id)::int AS variant_count,
            COUNT(v.id) FILTER (WHERE v.is_active)::int AS active_variant_count,
            COALESCE(SUM(v.stock_quantity) FILTER (WHERE v.is_active), 0)::int AS total_stock
     FROM products p
     LEFT JOIN product_variants v ON v.product_id = p.id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     GROUP BY p.id
     ORDER BY p.updated_at DESC`,
    params
  );

  return result.rows.map((product) => ({
    ...product,
    price: Number(product.price),
    image: asArray(product.image_urls)[0] || '/images/raya-placeholder.svg',
    fulfillmentLabel: product.fulfillment_mode === 'pre_order' ? 'Pre-Order' : 'Ready Stock'
  }));
}

export async function getProductAdminById(id) {
  const productResult = await query('SELECT * FROM products WHERE id = $1 LIMIT 1', [id]);
  if (productResult.rows.length === 0) return null;
  const product = productResult.rows[0];

  const variantResult = await query(
    `SELECT * FROM product_variants WHERE product_id = $1 ORDER BY id`,
    [id]
  );

  return {
    ...product,
    price: Number(product.price),
    image_urls: asArray(product.image_urls),
    size_chart: asArray(product.size_chart),
    variants: variantResult.rows.map((variant) => ({
      ...variant,
      price: Number(variant.price),
      stock_quantity: Number(variant.stock_quantity),
      weight_grams: Number(variant.weight_grams),
      low_stock_threshold: Number(variant.low_stock_threshold)
    }))
  };
}