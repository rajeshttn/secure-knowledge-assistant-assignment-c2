import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/app.js';
import { createApiKey, revokeApiKeyById } from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import { UNAUTHORIZED_BODY } from '../../src/shared/constants.js';
import type { Team } from '../../src/shared/types.js';
import { resetTestDatabase } from '../helpers/db.js';

describe('auth middleware (HTTP)', () => {
  const app = createApp(getPool());
  const keys = {} as Record<Team, string>;
  let revokedKey = '';

  beforeAll(async () => {
    await resetTestDatabase();
    const pool = getPool();
    for (const team of ['hr', 'finance', 'general'] as const) {
      keys[team] = (await createApiKey(pool, team, `test-${team}`)).rawKey;
    }
    const revoked = await createApiKey(pool, 'general', 'test-revoked');
    await revokeApiKeyById(pool, revoked.id);
    revokedKey = revoked.rawKey;
  });

  afterAll(async () => {
    await closePool();
  });

  it('keeps /health public', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it.each(['hr', 'finance', 'general'] as const)(
    'accepts a valid %s key and derives the team from the database',
    async (team) => {
      const response = await request(app)
        .get('/health/secure')
        .set('Authorization', `Bearer ${keys[team]}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'ok', team });
    },
  );

  it('also accepts the x-api-key header', async () => {
    const response = await request(app).get('/health/secure').set('x-api-key', keys.finance);
    expect(response.status).toBe(200);
    expect(response.body.team).toBe('finance');
  });

  it('ignores any team the client tries to claim', async () => {
    const response = await request(app)
      .get('/health/secure?team=hr')
      .set('Authorization', `Bearer ${keys.general}`)
      .set('x-team', 'hr');
    expect(response.status).toBe(200);
    expect(response.body.team).toBe('general');
  });

  it('returns identical 401 responses for missing, wrong, malformed and revoked keys', async () => {
    const attempts = [
      request(app).get('/health/secure'),
      request(app).get('/health/secure').set('Authorization', 'Bearer ksk_not-a-real-key'),
      request(app).get('/health/secure').set('Authorization', 'Basic dXNlcjpwYXNz'),
      request(app).get('/health/secure').set('x-api-key', 'ksk_not-a-real-key'),
      request(app).get('/health/secure').set('Authorization', `Bearer ${revokedKey}`),
    ];
    const responses = await Promise.all(attempts);

    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(response.body).toEqual(UNAUTHORIZED_BODY);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    }
    // Byte-for-byte the same body, so the reason for failure is never revealed.
    expect(new Set(responses.map((r) => r.text)).size).toBe(1);
  });

  it('never echoes the presented key back', async () => {
    const response = await request(app)
      .get('/health/secure')
      .set('Authorization', 'Bearer ksk_secret-probe-value');
    expect(response.text).not.toContain('ksk_secret-probe-value');
  });
});
