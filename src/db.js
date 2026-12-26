import pg from 'pg';
import { config } from './config.js';

/**
 * Database access with two backends:
 *  - Neon/pooled PostgreSQL via `DATABASE_URL` (runtime)
 *  - PGlite (real PostgreSQL compiled to WASM) when USE_PGLITE=1, used by local tests
 *
 * Keep all queries inside `transaction()` for checkout/webhook work so inventory
 * moves and order state changes commit or roll back atomically.
 */

const usePglite = config.usePglite;
let pool;
let pglite;

if (usePglite) {
  const { PGlite } = await import('@electric-sql/pglite');
  pglite = new PGlite();
} else {
  pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: Number(process.env.PG_POOL_MAX || 10),
    ssl: config.databaseSsl ? {} : false,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    idle_in_transaction_session_timeout: 30_000,
    application_name: 'raya-drop'
  });

  pool.on('error', (error) => {
    console.error('[db] idle client error', error.message);
  });
}

async function runQuery(client, text, params) {
  if (usePglite) {
    const result = await pglite.query(text, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }
  return client.query(text, params);
}

export async function query(text, params) {
  return runQuery(usePglite ? pglite : pool, text, params);
}

export async function transaction(fn) {
  if (usePglite) {
    await pglite.query('BEGIN');
    try {
      const result = await fn({
        query: (text, params) => runQuery(pglite, text, params)
      });
      await pglite.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await pglite.query('ROLLBACK');
      } catch {
        // Ignore rollback errors; the original error is more useful.
      }
      throw error;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors; the original error is more useful.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function exec(sql) {
  if (usePglite) return pglite.exec(sql);
  return pool.query(sql);
}

export async function close() {
  if (usePglite) await pglite.close();
  else await pool.end();
}

export async function healthCheck() {
  const result = await query('SELECT 1 AS ok');
  return result.rows[0]?.ok === 1;
}