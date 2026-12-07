import { closePool, getPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { logger } from '../src/shared/logger.js';

try {
  const applied = await runMigrations(getPool());
  logger.info({ applied }, applied.length ? 'Migrations applied' : 'Database already up to date');
} catch (error) {
  logger.error({ err: error }, 'Migration failed');
  process.exitCode = 1;
} finally {
  await closePool();
}
