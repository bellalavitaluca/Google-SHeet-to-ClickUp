import { config } from './config.js';
import { buildServer } from './server.js';
import { closeDb } from './store/db.js';
import { runMigrations } from './store/migrate.js';

/**
 * Cloud Run entrypoint. Migrations run at boot so a deploy and its schema
 * change land together; the advisory lock inside Postgres makes that safe even
 * when several instances start at once.
 */
async function main(): Promise<void> {
  const settings = config();
  const app = buildServer();

  if (process.env.RUN_MIGRATIONS_ON_BOOT !== 'false') {
    await runMigrations((message) => app.log.info(message));
  }

  await app.listen({ port: settings.PORT, host: '0.0.0.0' });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      app.log.info(`${signal} received, shutting down`);
      void app
        .close()
        .then(closeDb)
        .then(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
