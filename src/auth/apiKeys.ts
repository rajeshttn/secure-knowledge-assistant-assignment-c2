import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { AuthContext, Team } from '../shared/types.js';

const KEY_PREFIX_LENGTH = 8;
const TEAMS: readonly Team[] = ['hr', 'finance', 'general'];

export function isTeam(value: string): value is Team {
  return (TEAMS as readonly string[]).includes(value);
}

/** SHA-256 of the raw key. Keys are long random strings, so a fast hash is sufficient. */
export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

/** A new random key. The team is NOT encoded in the key; it lives only in the database. */
export function generateApiKey(): string {
  return `ksk_${randomBytes(24).toString('hex')}`;
}

/** Safe-to-log identifier: the first characters of the key only. */
export function keyPrefixOf(rawKey: string): string {
  return rawKey.slice(0, KEY_PREFIX_LENGTH);
}

export interface CreatedKey {
  id: number;
  rawKey: string;
  prefix: string;
  team: Team;
  label: string;
}

/** Create a key and return the raw value ONCE. Only the hash is stored. */
export async function createApiKey(pool: pg.Pool, team: Team, label: string): Promise<CreatedKey> {
  const rawKey = generateApiKey();
  const prefix = keyPrefixOf(rawKey);
  const result = await pool.query<{ id: number }>(
    `INSERT INTO api_keys (key_hash, key_prefix, team, label) VALUES ($1, $2, $3, $4) RETURNING id`,
    [hashApiKey(rawKey), prefix, team, label],
  );
  return { id: result.rows[0]!.id, rawKey, prefix, team, label };
}

export async function revokeApiKeysByLabel(pool: pg.Pool, label: string): Promise<number> {
  const result = await pool.query(
    `UPDATE api_keys SET revoked_at = now() WHERE label = $1 AND revoked_at IS NULL`,
    [label],
  );
  return result.rowCount ?? 0;
}

export async function revokeApiKeyById(pool: pg.Pool, id: number): Promise<void> {
  await pool.query(`UPDATE api_keys SET revoked_at = now() WHERE id = $1`, [id]);
}

/**
 * Look up a presented key. Returns the caller identity, or null for
 * missing, unknown or revoked keys (callers cannot tell these apart).
 */
export async function verifyApiKey(
  pool: pg.Pool,
  rawKey: string | undefined | null,
): Promise<AuthContext | null> {
  if (!rawKey || rawKey.length > 256) return null;

  const result = await pool.query<{ id: number; team: string; key_prefix: string }>(
    `SELECT id, team, key_prefix FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL`,
    [hashApiKey(rawKey)],
  );
  const row = result.rows[0];
  if (!row || !isTeam(row.team)) return null;

  return { team: row.team, keyId: row.id, keyPrefix: row.key_prefix };
}
