import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createApiKey, revokeApiKeysByLabel } from '../src/auth/apiKeys.js';
import { closePool, getPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import type { Team } from '../src/shared/types.js';

/**
 * Create test API keys for each team (plus one revoked key for the "revoked key" attack).
 * Only SHA-256 hashes go to the database. Raw keys are written once to a gitignored
 * file (and optionally printed with --print, used by Docker on first start).
 *
 *   npm run seed-keys             create keys if none exist
 *   npm run seed-keys -- --rotate revoke the old seeded keys and create new ones
 */
const KEYS_FILE = process.env.KEYS_FILE ?? '.keys.local';
const args = new Set(process.argv.slice(2));
const rotate = args.has('--rotate');
const printKeys = args.has('--print');

const SEEDS: { env: string; team: Team; label: string }[] = [
  { env: 'HR_KEY', team: 'hr', label: 'seed-hr' },
  { env: 'FINANCE_KEY', team: 'finance', label: 'seed-finance' },
  { env: 'GENERAL_KEY', team: 'general', label: 'seed-general' },
];

try {
  const pool = getPool();
  await runMigrations(pool);

  const existing = await pool.query<{ label: string }>(
    `SELECT DISTINCT label FROM api_keys WHERE label LIKE 'seed-%' AND revoked_at IS NULL`,
  );

  if (existing.rowCount && !rotate) {
    console.log(
      `Seed keys already exist (${existing.rows.map((r) => r.label).join(', ')}). ` +
        `Raw keys are only shown at creation. Use "--rotate" to replace them.`,
    );
  } else {
    for (const label of [...SEEDS.map((s) => s.label), 'seed-revoked']) {
      await revokeApiKeysByLabel(pool, label);
    }

    const lines: string[] = [];
    for (const seed of SEEDS) {
      const created = await createApiKey(pool, seed.team, seed.label);
      lines.push(`${seed.env}=${created.rawKey}`);
    }
    // A key that is created and immediately revoked: used by the security tests (A6).
    const revoked = await createApiKey(pool, 'general', 'seed-revoked');
    await pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [revoked.id]);
    lines.push(`REVOKED_KEY=${revoked.rawKey}`);

    await writeFile(KEYS_FILE, `${lines.join('\n')}\n`, { mode: 0o600 });
    console.log(`Created ${lines.length} keys. Raw keys saved to ${KEYS_FILE} (gitignored).`);
    if (printKeys) {
      console.log('--- Save these now; they are not shown again ---');
      console.log(lines.join('\n'));
    }
    if (!existsSync(KEYS_FILE)) {
      console.warn(`Warning: could not find ${KEYS_FILE} after writing.`);
    }
  }
} catch (error) {
  console.error('Seeding keys failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
