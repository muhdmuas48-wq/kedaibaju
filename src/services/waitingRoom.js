import { query, transaction } from '../db.js';
import { randomToken, sha256 } from '../auth.js';
import { AppError } from '../utils/errors.js';

const ENTRY_TTL_MINUTES = 30;
const MAX_ENTRIES_PER_SESSION_PER_HOUR = 20;

export async function enterWaitingRoom(sessionKey) {
  const settings = (await query('SELECT waiting_room_enabled FROM store_settings WHERE id = 1 LIMIT 1')).rows[0];
  if (!settings.waiting_room_enabled) {
    return { admitted: true, waitingRoomEnabled: false, token: null };
  }

  const recent = await query(
    `SELECT COUNT(*)::int AS count FROM waiting_room_entries
     WHERE session_key = $1 AND created_at > now() - interval '1 hour'`,
    [sessionKey]
  );
  if (recent.rows[0].count >= MAX_ENTRIES_PER_SESSION_PER_HOUR) {
    throw new AppError('Terlalu banyak permintaan ruang tunggu. Sila cuba kemudian.', 429, 'QUEUE_RATE_LIMIT');
  }

  const token = randomToken(24);
  const inserted = await query(
    `INSERT INTO waiting_room_entries (token, session_key, status, expires_at)
     VALUES ($1, $2, 'waiting', now() + ($3 || ' minutes')::interval)
     RETURNING created_at, expires_at`,
    [token, sessionKey, String(ENTRY_TTL_MINUTES)]
  );

  const position = await query(
    `SELECT COUNT(*)::int AS count FROM waiting_room_entries
     WHERE status = 'waiting' AND created_at <= $1`,
    [inserted.rows[0].created_at]
  );

  return {
    token,
    position: position.rows[0].count,
    waitingRoomEnabled: true,
    expiresAt: inserted.rows[0].expires_at
  };
}

export async function getWaitingStatus(token) {
  const result = await query(
    `SELECT id, token, status, created_at, admitted_at, expires_at, order_id
     FROM waiting_room_entries WHERE token = $1 LIMIT 1`,
    [String(token)]
  );
  if (result.rows.length === 0) {
    const error = new AppError('Tempahan ruang tunggu tidak dijumpai.', 404, 'WAITING_NOT_FOUND');
    error.status = 404;
    throw error;
  }

  const entry = result.rows[0];
  if (entry.status === 'expired' || new Date(entry.expires_at) < new Date()) {
    await query(`UPDATE waiting_room_entries SET status = 'expired' WHERE id = $1 AND status <> 'expired'`, [entry.id]);
    const error = new AppError('Tempahan ruang tunggu tamat. Sila masuk semula.', 410, 'WAITING_EXPIRED');
    throw error;
  }

  if (entry.status === 'admitted') {
    return {
      status: 'admitted',
      token: entry.token,
      orderId: entry.order_id,
      checkoutUrl: `/checkout?token=${encodeURIComponent(entry.token)}`
    };
  }

  const position = await query(
    `SELECT COUNT(*)::int AS count FROM waiting_room_entries
     WHERE status = 'waiting' AND created_at <= $1`,
    [entry.created_at]
  );

  return {
    status: 'waiting',
    position: position.rows[0].count,
    token: entry.token,
    checkoutUrl: null
  };
}

export async function admitWaitingRoom() {
  return transaction(async (client) => {
    const settings = (await client.query('SELECT waiting_room_enabled, waiting_capacity FROM store_settings WHERE id = 1 LIMIT 1')).rows[0];
    if (!settings.waiting_room_enabled) return { admitted: 0, expired: 0 };

    const expiredWaiting = await client.query(
      `UPDATE waiting_room_entries SET status = 'expired'
       WHERE status = 'waiting' AND expires_at <= now()
       RETURNING id`
    );

    const staleAdmitted = await client.query(
      `UPDATE waiting_room_entries SET status = 'expired'
       WHERE status = 'admitted' AND order_id IS NULL AND admitted_at < now() - interval '15 minutes'
       RETURNING id`
    );

    const eligible = await client.query(
      `SELECT id FROM waiting_room_entries
       WHERE status = 'waiting' AND expires_at > now()
       ORDER BY created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [settings.waiting_capacity]
    );

    if (eligible.rows.length === 0) {
      return { admitted: 0, expired: expiredWaiting.rowCount + staleAdmitted.rowCount };
    }

    const ids = eligible.rows.map((row) => row.id);
    const admitted = await client.query(
      `UPDATE waiting_room_entries
       SET status = 'admitted', admitted_at = now()
       WHERE id = ANY($1::uuid[])
       RETURNING id`,
      [ids]
    );

    return { admitted: admitted.rowCount, expired: expiredWaiting.rowCount + staleAdmitted.rowCount };
  });
}

export async function consumeWaitingToken(token, orderId) {
  const result = await query(
    `UPDATE waiting_room_entries
     SET order_id = $2
     WHERE token = $1 AND status = 'admitted' AND order_id IS NULL
     RETURNING id`,
    [String(token), orderId]
  );
  return result.rowCount > 0;
}

export function waitingSessionKey(req) {
  return sha256(`${req.ip || 'unknown'}|${req.get('user-agent') || ''}`).slice(0, 64);
}