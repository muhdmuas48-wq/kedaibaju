import { config, assertConfig } from './config.js';
import { runMigrations } from '../scripts/migrate.js';
import { createApp } from './app.js';
import { startJobs } from './jobs.js';
import { close, healthCheck } from './db.js';

async function main() {
  assertConfig();

  const autoMigrate = process.env.AUTO_MIGRATE === 'false' ? false : config.nodeEnv !== 'production';
  if (autoMigrate) {
    await runMigrations();
  }

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[raya-drop] listening on ${config.baseUrl} (${config.nodeEnv})`);
    console.log(`[raya-drop] database: ${config.usePglite ? 'PGlite (in-memory)' : 'Neon PostgreSQL'}`);
  });

  const stopJobs = startJobs();
  let shuttingDown = false;

  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[raya-drop] ${signal} received, shutting down`);
    server.close(async () => {
      stopJobs();
      try {
        await healthCheck();
      } catch {
        // Ignore health check during shutdown.
      }
      await close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('[raya-drop] startup failed:', error.message);
  process.exit(1);
});