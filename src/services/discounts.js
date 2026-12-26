import { toSen } from '../utils/money.js';
import { ValidationError } from '../utils/errors.js';

function couponError(message) {
  return new ValidationError(message, 'COUPON_ERROR');
}

export async function resolveDiscount(db, code, subtotalSen) {
  const cleanCode = String(code || '').trim();
  if (!cleanCode) return null;

  const runQuery = typeof db === 'function' ? db : (text, params) => db.query(text, params);
  const result = await runQuery(
    `SELECT id, code, type, value, min_subtotal, max_uses, used_count
     FROM discount_codes
     WHERE UPPER(code) = UPPER($1)
       AND is_active = true
       AND (starts_at IS NULL OR starts_at <= now())
       AND (expires_at IS NULL OR expires_at > now())
       AND (max_uses IS NULL OR used_count < max_uses)
     LIMIT 1`,
    [cleanCode]
  );

  if (result.rows.length === 0) throw couponError('Kod diskaun tidak sah, telah luput, atau hadir.');
  const coupon = result.rows[0];

  if (toSen(coupon.min_subtotal) > subtotalSen) {
    throw couponError(`Diskaun minimum subtotal ${formatSen(toSen(coupon.min_subtotal))}.`);
  }

  const discountSen =
    coupon.type === 'percent'
      ? Math.floor((subtotalSen * Number(coupon.value)) / 100)
      : Math.min(toSen(coupon.value), subtotalSen);

  return { ...coupon, discountSen };
}

export async function consumeDiscount(client, coupon) {
  const result = await client.query(
    `UPDATE discount_codes
     SET used_count = used_count + 1
     WHERE id = $1 AND (max_uses IS NULL OR used_count < max_uses)
     RETURNING id`,
    [coupon.id]
  );
  if (result.rowCount === 0) throw couponError('Kod diskaun ini telah habis kuota.');
  return coupon;
}

function formatSen(sen) {
  return `RM ${(sen / 100).toFixed(2)}`;
}