import { closePool, getPool } from '../src/db/pool.js';

/**
 * Print the most recent audit rows.
 *   npm run audit:tail          last 20 rows
 *   npm run audit:tail -- 50    last 50 rows
 */
const requested = Number.parseInt(process.argv[2] ?? '20', 10);
const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 500) : 20;

try {
  const { rows } = await getPool().query(
    `SELECT id, to_char(ts, 'YYYY-MM-DD HH24:MI:SS') AS time, team, key_prefix, channel, tool,
            query, outcome, result_count AS results, latency_ms AS ms
       FROM audit_log ORDER BY id DESC LIMIT $1`,
    [limit],
  );
  if (rows.length === 0) console.log('The audit log is empty.');
  else console.table(rows.reverse());
} catch (error) {
  console.error('Could not read the audit log:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
