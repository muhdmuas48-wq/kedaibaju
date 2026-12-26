import { config } from '../../config.js';
import { AppError } from '../../utils/errors.js';
import * as mock from './mock.js';
import * as toyibpay from './toyyibpay.js';
import * as billplz from './billplz.js';

const adapters = { mock, toyibpay, billplz };

export async function createPayment({ order, items }) {
  const adapter = adapters[config.paymentProvider];
  if (!adapter) {
    throw new AppError(`Unknown payment provider: ${config.paymentProvider}.`, 500, 'CONFIG_ERROR');
  }
  return adapter.createPayment({ order, items });
}

export function createMockWebhook(order, outcome) {
  return mock.createMockWebhook(order, outcome);
}

export function isMockProvider() {
  return config.paymentProvider === 'mock';
}