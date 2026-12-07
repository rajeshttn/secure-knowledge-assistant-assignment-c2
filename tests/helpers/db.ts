import { runMigrations } from '../../src/db/migrate.js';
import { getPool } from '../../src/db/pool.js';

/** Apply migrations to the test database and wipe all data tables. */
export async function resetTestDatabase(): Promise<void> {
  const pool = getPool();
  await runMigrations(pool);
  await pool.query('TRUNCATE chunks, documents, api_keys, audit_log RESTART IDENTITY CASCADE');
}
