import { toSen } from '../utils/money.js';
import { ValidationError } from '../utils/errors.js';

export function normalizeItemQuantities(inputItems) {
  if (!Array.isArray(inputItems) || inputItems.length === 0) {
    throw new ValidationError('Keranjang kosong.');
  }

  const quantities = new Map();
  for (const item of inputItems) {
    const variantId = String(item?.variantId || item?.variant_id || '').trim();
    const quantity = Number(item?.quantity ?? 1);
    if (!variantId || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError('Item keranjang tidak sah.');
    }
    quantities.set(variantId, (quantities.get(variantId) || 0) + quantity);
  }

  return [...quantities.entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
}

export function validateOrderLimits(items, settings) {
  const totalItems = items.reduce((total, item) => total + item.quantity, 0);
  if (totalItems > settings.max_items_per_order) {
    throw new ValidationError(`Hadiah maksimum ${settings.max_items_per_order} items pesanan.`);
  }
  for (const item of items) {
    if (item.quantity > settings.max_quantity_per_variant) {
      throw new ValidationError(`Saiz/varian ini maksimum ${settings.max_quantity_per_variant} unit.`);
    }
  }
  return totalItems;
}