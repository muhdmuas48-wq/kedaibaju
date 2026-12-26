import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, assertConfig } from '../src/config.js';
import { exec, query, transaction } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', 'migrations');

async function ensureMigrationsTable() {
  await exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
}

export async function runMigrations() {
  const files = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error('No migration files found.');

  await ensureMigrationsTable();
  const applied = new Set((await query('SELECT version FROM schema_migrations')).rows.map((row) => row.version));

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    console.log(`[migrate] applying ${file}`);

    if (config.usePglite) {
      await exec(sql);
      await query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    } else {
      await transaction(async (client) => {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      });
    }
  }

  console.log('[migrate] up to date');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertConfig();
  runMigrations()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('[migrate] failed:', error.message);
      process.exit(1);
    });
}