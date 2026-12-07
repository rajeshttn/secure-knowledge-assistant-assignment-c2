import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createApiKey,
  hashApiKey,
  revokeApiKeyById,
  verifyApiKey,
} from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import { resetTestDatabase } from '../helpers/db.js';

describe('api keys (database)', () => {
  beforeAll(async () => {
    await resetTestDatabase();
  });
  afterAll(async () => {
    await closePool();
  });

  it('creates the schema with a 768-dimension vector column', async () => {
    const result = await getPool().query(
      `SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute
       WHERE attrelid = 'chunks'::regclass AND attname = 'embedding'`,
    );
    expect(result.rows[0].type).toBe('vector(768)');
  });

  it('stores only the hash, never the raw key', async () => {
    const pool = getPool();
    const created = await createApiKey(pool, 'hr', 'test-hr');
    const dump = await pool.query('SELECT * FROM api_keys');
    expect(JSON.stringify(dump.rows)).not.toContain(created.rawKey);
    expect(dump.rows[0].key_hash).toBe(hashApiKey(created.rawKey));
  });

  it('verifies a valid key and returns the team from the database', async () => {
    const pool = getPool();
    const created = await createApiKey(pool, 'finance', 'test-finance');
    const auth = await verifyApiKey(pool, created.rawKey);
    expect(auth?.team).toBe('finance');
    expect(auth?.keyPrefix).toBe(created.prefix);
  });

  it('rejects missing, wrong and revoked keys the same way (null)', async () => {
    const pool = getPool();
    const created = await createApiKey(pool, 'general', 'test-revoked');
    await revokeApiKeyById(pool, created.id);
    expect(await verifyApiKey(pool, undefined)).toBeNull();
    expect(await verifyApiKey(pool, '')).toBeNull();
    expect(await verifyApiKey(pool, 'ksk_not-a-real-key')).toBeNull();
    expect(await verifyApiKey(pool, created.rawKey)).toBeNull();
  });
});
