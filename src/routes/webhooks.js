import express from 'express';
import { config } from '../config.js';
import { getSignatureHeader, sha256, verifyHmacSignature } from '../auth.js';
import { processPaymentWebhook } from '../services/webhooks.js';

const router = express.Router();
const ALLOWED_PROVIDERS = new Set(['mock', 'toyibpay', 'billplz']);

router.post('/payments/:provider', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res, next) => {
  try {
    const provider = req.params.provider;
    if (!ALLOWED_PROVIDERS.has(provider)) return res.status(404).json({ error: 'Unknown provider.' });

    const signature = getSignatureHeader(req.headers);
    if (!verifyHmacSignature(req.body, signature, config.paymentWebhookSecret)) {
      return res.status(401).json({ error: 'Invalid webhook signature.' });
    }

    let payload;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON body.' });
    }
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'Invalid webhook payload.' });
    }

    const idempotencyKey = req.get('idempotency-key') || payload.id || sha256(req.body);
    const eventType = payload.type || payload.event_type || payload.eventType || null;

    const result = await processPaymentWebhook({ provider, idempotencyKey, payload, eventType });
    return res.status(200).json({ received: true, ...result });
  } catch (error) {
    // Return 500 so the gateway can retry. The webhook row is rolled back with the
    // failed transaction, so a retry is not blocked by the idempotency key.
    console.error('[webhook] processing failed', error.message);
    return res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

export default router;