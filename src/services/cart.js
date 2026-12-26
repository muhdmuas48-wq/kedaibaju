import { query } from '../db.js';
import { normalizeItemQuantities, validateOrderLimits } from './pricing.js';
import { resolveDiscount } from './discounts.js';
import { calculateShippingSen, shippingZoneForState } from './shipping.js';
import { fromSen, toSen } from '../utils/money.js';
import { ValidationError } from '../utils/errors.js';
import { asArray } from './catalog.js';

const CART_SQL = `
  SELECT
    v.id, v.product_id, v.sku, v.size, v.color, v.price, v.stock_quantity,
    v.weight_grams, v.is_family_set, v.is_active AS variant_active,
    p.id AS product_id, p.slug AS product_slug, p.name AS product_name,
    p.category, p.image_urls, p.fulfillment_mode, p.pre_order_lead_days,
    p.low_stock_threshold AS product_low_stock_threshold, p.is_active AS product_active
  FROM product_variants v
  JOIN products p ON p.id = v.product_id
  WHERE v.id = ANY($1::uuid[])
`;

export async function getCartLines(inputItems) {
  const items = normalizeItemQuantities(inputItems);
  const result = await query(CART_SQL, [items.map((item) => item.variantId)]);
  const byId = new Map(result.rows.map((row) => [row.id, row]));

  return items.map((item) => {
    const row = byId.get(item.variantId);
    if (!row || !row.variant_active || !row.product_active) {
      throw new ValidationError('Produk atau varian ini tidak lagi tersedia. Silakan kemas kini keranjang.');
    }

    const images = asArray(row.image_urls);
    const unitPriceSen = toSen(row.price);
    const lineTotalSen = unitPriceSen * item.quantity;

    return {
      variantId: row.id,
      productId: row.product_id,
      quantity: item.quantity,
      sku: row.sku,
      size: row.size,
      color: row.color,
      variantLabel: [row.size, row.color].filter(Boolean).join(' · '),
      unitPriceSen,
      lineTotalSen,
      unitPrice: fromSen(unitPriceSen),
      lineTotal: fromSen(lineTotalSen),
      weightGrams: Number(row.weight_grams),
      image: images[0] || '/images/raya-placeholder.svg',
      available: Number(row.stock_quantity) > 0,
      stockQuantity: Number(row.stock_quantity),
      isFamilySet: Boolean(row.is_family_set),
      lowStock: Number(row.stock_quantity) <= Number(row.product_low_stock_threshold),
      product: {
        id: row.product_id,
        slug: row.product_slug,
        name: row.product_name,
        category: row.category,
        fulfillmentMode: row.fulfillment_mode,
        preOrderLeadDays: Number(row.pre_order_lead_days),
        image: images[0] || '/images/raya-placeholder.svg'
      }
    };
  });
}

export async function buildQuote({ items, state, couponCode }) {
  if (!state) throw new ValidationError('Silakan pilih negeri penghantaran.');
  const zone = shippingZoneForState(state);
  const lines = await getCartLines(items);
  const settings = (await query('SELECT * FROM store_settings WHERE id = 1 LIMIT 1')).rows[0];
  validateOrderLimits(
    lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
    settings
  );

  const subtotalSen = lines.reduce((total, line) => total + line.lineTotalSen, 0);
  const coupon = await resolveDiscount(query, couponCode, subtotalSen);
  const discountSen = coupon?.discountSen || 0;
  const merchandiseSen = subtotalSen - discountSen;
  const weightGrams = lines.reduce((total, line) => total + line.quantity * line.weightGrams, 0);

  const shippingSen = calculateShippingSen({ state, merchandiseSen, weightGrams });
  const totalSen = merchandiseSen + shippingSen;

  return {
    currency: 'MYR',
    zone,
    items: lines.map((line) => ({ ...line })),
    totals: {
      subtotalSen,
      discountSen,
      merchandiseSen,
      shippingSen,
      totalSen,
      subtotal: fromSen(subtotalSen),
      discount: fromSen(discountSen),
      shipping: fromSen(shippingSen),
      total: fromSen(totalSen)
    },
    coupon: coupon
      ? { code: coupon.code, type: coupon.type, value: coupon.value, discountSen }
      : null
  };
}

export async function quoteForCheckout({ items, state, postcode, couponCode }) {
  if (postcode !== undefined && postcode !== '' && !/^\d{5}$/.test(String(postcode))) {
    throw new ValidationError('Poskod mesti 5 digit.');
  }
  return buildQuote({ items, state, couponCode });
}