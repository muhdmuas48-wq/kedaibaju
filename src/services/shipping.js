import { config } from '../config.js';
import { toSen } from '../utils/money.js';
import { isSemenanjung } from '../utils/validate.js';

export function shippingZoneForState(state) {
  return isSemenanjung(state) ? 'semenanjung' : 'sabah_sarawak';
}

export function calculateShippingSen({ state, merchandiseSen, weightGrams }) {
  const zone = shippingZoneForState(state);
  const rates = config.shipping[zone];
  if (!rates) throw new Error('Unknown shipping zone.');

  const billableKg = Math.max(Number(weightGrams) || 0, 500) / 1000;
  let shippingSen = toSen(rates.base) + Math.round(toSen(rates.perKg) * billableKg);

  if (Number(merchandiseSen) >= toSen(rates.freeOver)) shippingSen = 0;

  return Math.max(0, shippingSen);
}