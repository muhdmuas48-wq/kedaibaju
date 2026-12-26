import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { requireTrustedOrigin } from './auth.js';
import { formatMyRinggit } from './utils/money.js';
import { formatDateTime, formatDate } from './utils/format.js';
import { isSemenanjung, states } from './utils/validate.js';
import { scriptJson } from './utils/escape.js';
import { AppError } from './utils/errors.js';
import pagesRoutes from './routes/pages.js';
import apiRoutes from './routes/api.js';
import adminRoutes from './routes/admin.js';
import webhookRouter from './routes/webhooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const viewsDir = path.join(__dirname, '..', 'views');
const publicDir = path.join(__dirname, '..', 'public');

export function createApp() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', viewsDir);
  app.set('trust proxy', config.nodeEnv === 'production' ? 1 : false);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    next();
  });

  app.use(
    express.static(publicDir, {
      maxAge: config.nodeEnv === 'production' ? '7d' : 0,
      etag: true
    })
  );

  // Webhooks must see the raw body for HMAC verification, so this router is
  // mounted before the global JSON parser.
  app.use('/webhooks', webhookRouter);

  app.use((req, res, next) => {
    if (req.path.startsWith('/webhooks')) return next();
    return requireTrustedOrigin(req, res, next);
  });

  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: true, limit: '256kb' }));

  app.use((req, res, next) => {
    res.locals.formatRings = formatMyRinggit;
    res.locals.formatDateTime = formatDateTime;
    res.locals.formatDate = formatDate;
    res.locals.states = states;
    res.locals.isSemenanjung = isSemenanjung;
    res.locals.scriptJson = scriptJson;
    res.locals.currentYear = new Date().getFullYear();
    res.locals.path = req.path;
    return next();
  });

  app.use('/api', apiRoutes);
  app.use('/', pagesRoutes);
  app.use('/admin', adminRoutes);

  app.use((req, res) => {
    if (req.path.startsWith('/api/') || req.get('accept')?.includes('application/json')) {
      return res.status(404).json({ error: 'Not found.' });
    }
    return res.status(404).render('404', { title: 'Halaman tidak dijumpai', message: 'Hal yang anda cari tidak wujud atau telah dipindah.' });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);

    const status = Number(error.status) || 500;
    if (status >= 500) console.error('[error]', error);

    if (req.path.startsWith('/api/') || req.get('accept')?.includes('application/json') || req.xhr) {
      return res.status(status).json({
        error: status >= 500 ? 'Server ralat. Sila cuba lagi.' : error.message,
        code: error.code || undefined
      });
    }

    return res.status(status).render('error', {
      title: status >= 500 ? 'Ralat sistem' : 'Tidak boleh teruskan',
      message: status >= 500 ? 'Ralat sistem berlaku. Sila cuba lagi sebentar.' : error.message,
      code: status
    });
  });

  return app;
}