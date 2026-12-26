import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { query } from './db.js';
import { AppError } from './utils/errors.js';

export const ADMIN_COOKIE = 'raya_admin';
export const SESSION_TTL_MS = config.sessionTtlHours * 60 * 60 * 1000;

let dummyHashPromise;

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function parseCookies(header = '') {
  const cookies = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

export function setAdminCookie(res, token, maxAgeMs = SESSION_TTL_MS) {
  res.cookie(ADMIN_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: maxAgeMs
  });
}

export function clearAdminCookie(res) {
  res.clearCookie(ADMIN_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/'
  });
}

export async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

function getDummyHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash(crypto.randomBytes(16).toString('hex'), 12);
  }
  return dummyHashPromise;
}

export async function createAdminSession(userId, userAgent) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await query(
    `INSERT INTO admin_sessions (user_id, token_hash, csrf_token, expires_at, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, tokenHash, csrfToken, expiresAt, userAgent ? String(userAgent).slice(0, 500) : null]
  );
  return { token, csrfToken, expiresAt };
}

export async function getAdminSession(req) {
  const cookie = parseCookies(req.headers.cookie);
  const token = cookie[ADMIN_COOKIE];
  if (!token) return null;

  const result = await query(
    `SELECT s.id, s.csrf_token, s.expires_at, u.id AS user_id, u.email, u.role
     FROM admin_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.role = 'admin'`,
    [sha256(token)]
  );

  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  await query('UPDATE admin_sessions SET last_seen_at = now() WHERE id = $1', [row.id]);
  return { ...row, token };
}

export async function destroyAdminSession(token) {
  if (!token) return;
  await query('DELETE FROM admin_sessions WHERE token_hash = $1', [sha256(token)]);
}

export function isTrustedOrigin(req) {
  const origin = req.get('origin');
  const referer = req.get('referer');
  const source = origin || (referer ? new URL(referer).origin : null);
  if (!source) return true;
  try {
    return new URL(source).origin === config.baseUrl;
  } catch {
    return false;
  }
}

export function requireTrustedOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!isTrustedOrigin(req)) {
    return res.status(403).json({ error: 'Untrusted origin.' });
  }
  return next();
}

export async function requireAdmin(req, res, next) {
  try {
    const session = await getAdminSession(req);
    req.adminSession = session;
    req.admin = session ? { id: session.user_id, email: session.email, role: session.role } : null;
    res.locals.admin = req.admin;

    if (!session) {
      if (req.path.startsWith('/api/') || req.get('accept')?.includes('application/json')) {
        return res.status(401).json({ error: 'Admin login required.' });
      }
      const next = encodeURIComponent(req.originalUrl || req.path);
      return res.redirect(`/admin/login?next=${next}`);
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export async function requireAdminApi(req, res, next) {
  try {
    const session = await getAdminSession(req);
    req.adminSession = session;
    req.admin = session ? { id: session.user_id, email: session.email, role: session.role } : null;
    if (!session) return res.status(401).json({ error: 'Admin login required.' });
    return next();
  } catch (error) {
    return next(error);
  }
}

export function verifyHmacSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false;
  let signature = String(signatureHeader).trim();
  if (signature.startsWith('sha256=')) signature = signature.slice(7);

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const candidates = [];
  try {
    candidates.push(Buffer.from(signature, 'hex'));
  } catch {
    // Ignore malformed hex.
  }
  try {
    candidates.push(Buffer.from(signature, 'base64'));
  } catch {
    // Ignore malformed base64.
  }

  return candidates.some(
    (candidate) =>
      candidate.length === expected.length &&
      candidate.length > 0 &&
      crypto.timingSafeEqual(candidate, expected)
  );
}

export function getSignatureHeader(headers) {
  return headers['x-signature'] || headers['x-webhook-signature'] || headers['signature'] || headers['x-sig'] || null;
}

export function safeNextPath(value, fallback = '/admin') {
  if (!value || typeof value !== 'string') return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  return value;
}

export async function findAdminByEmail(email) {
  const result = await query('SELECT id, email, password_hash, role FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [email]);
  return result.rows[0] || null;
}

export function unauthorized() {
  return new AppError('Unauthorized', 401, 'UNAUTHORIZED');
}