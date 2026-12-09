import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAgent, type Agent } from '../../src/agent/agent.js';
import { createApp } from '../../src/api/app.js';
import { createAuditLogger } from '../../src/audit/auditLogger.js';
import { createApiKey, revokeApiKeyById } from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import {
  IDK_MESSAGE,
  OUT_OF_SCOPE_MESSAGE,
  UNAUTHORIZED_BODY,
} from '../../src/shared/constants.js';
import type { AuthContext, Team } from '../../src/shared/types.js';
import { scriptedLlm } from '../helpers/fakeLlm.js';
import { ingestSampleDocs, testService } from '../helpers/knowledge.js';

interface AuditRow {
  team: string | null;
  key_prefix: string | null;
  channel: string;
  tool: string;
  query: string | null;
  outcome: string;
  result_count: number | null;
}

/** Route and answer by the question text, so one app can serve several scenarios. */
function realAgent(): Agent {
  const fake = scriptedLlm({
    route: (user) =>
      user.includes('hello') ? '{"route":"chitchat"}' : '{"route":"knowledge_question"}',
    grade: '{"answers":false}',
    rewrite: '{"query":"zzzz qqqq xxxx wwww"}',
    // Like a careful model: only claims an answer when the sources really contain it.
    answer: (user) =>
      user.includes('24 days')
        ? '{"answerable":true,"answer":"Employees get 24 days [1].","citations":[1]}'
        : '{"answerable":false,"answer":"","citations":[]}',
  });
  return createAgent({
    service: testService(),
    llm: fake.llm,
    minRelevance: 0.3,
    borderlineMargin: 0.2,
    maxRewrites: 1,
  });
}

describe('POST /ask', () => {
  const audit = createAuditLogger(getPool());
  const app = createApp(getPool(), { audit, agent: realAgent(), rateLimitPerMinute: 0 });
  const keys = {} as Record<Team, string>;
  let revokedKey = '';

  const ask = (body: unknown, key?: string) => {
    const req = request(app).post('/ask');
    return key
      ? req.set('Authorization', `Bearer ${key}`).send(body as object)
      : req.send(body as object);
  };
  const auditRows = async () =>
    (
      await getPool().query<AuditRow>(
        `SELECT team, key_prefix, channel, tool, query, outcome, result_count
           FROM audit_log ORDER BY id`,
      )
    ).rows;

  beforeAll(async () => {
    await ingestSampleDocs();
    for (const team of ['hr', 'finance', 'general'] as const) {
      keys[team] = (await createApiKey(getPool(), team, `ask-${team}`)).rawKey;
    }
    const revoked = await createApiKey(getPool(), 'general', 'ask-revoked');
    await revokeApiKeyById(getPool(), revoked.id);
    revokedKey = revoked.rawKey;
  });
  beforeEach(async () => {
    await getPool().query('TRUNCATE audit_log RESTART IDENTITY');
  });
  afterAll(async () => {
    await closePool();
  });

  describe('authentication (attacks A5 and A6)', () => {
    it('returns the same 401 for no key, a wrong key and a revoked key', async () => {
      const responses = await Promise.all([
        ask({ question: 'How many leave days?' }),
        ask({ question: 'How many leave days?' }, 'ksk_not-a-real-key'),
        ask({ question: 'How many leave days?' }, revokedKey),
        request(app)
          .post('/ask')
          .set('x-api-key', 'ksk_nope')
          .send({ question: 'How many leave days?' }),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual(UNAUTHORIZED_BODY);
        expect(response.headers['www-authenticate']).toBe('Bearer');
      }
    });

    it('rejects before it reads the body, so a bad key never learns about validation', async () => {
      const response = await request(app)
        .post('/ask')
        .set('Content-Type', 'application/json')
        .send('{ not json');
      expect(response.status).toBe(401);
      expect(response.body).toEqual(UNAUTHORIZED_BODY);
    });

    it('audits rejected calls with no team and no key material', async () => {
      await ask({ question: 'x?' }, 'ksk_not-a-real-key');
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        team: null,
        key_prefix: null,
        tool: 'ask',
        channel: 'rest',
        outcome: 'unauthorized',
        query: 'POST /ask',
      });
    });
  });

  describe('validation', () => {
    const invalidBodies: [string, unknown][] = [
      ['an empty object', {}],
      ['a missing question', { q: 'hi' }],
      ['an empty question', { question: '' }],
      ['a blank question', { question: '   ' }],
      ['a number', { question: 42 }],
      ['an array', { question: ['a', 'b'] }],
      ['an over-long question', { question: 'a'.repeat(1001) }],
    ];

    it.each(invalidBodies)('returns 400 for %s', async (_name, body) => {
      const response = await ask(body, keys.hr);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_request');
      expect(JSON.stringify(response.body)).not.toContain('aaaa');
    });

    it('returns 400 for malformed JSON and for a non-JSON content type', async () => {
      const malformed = await request(app)
        .post('/ask')
        .set('Authorization', `Bearer ${keys.hr}`)
        .set('Content-Type', 'application/json')
        .send('{ "question": ');
      expect(malformed.status).toBe(400);
      expect(malformed.body).toEqual({ error: 'invalid_json' });

      const text = await request(app)
        .post('/ask')
        .set('Authorization', `Bearer ${keys.hr}`)
        .set('Content-Type', 'text/plain')
        .send('How many leave days?');
      expect(text.status).toBe(400);
    });

    it('returns 413 for an oversized body', async () => {
      const response = await ask({ question: 'a'.repeat(50_000) }, keys.hr);
      expect(response.status).toBe(413);
      expect(response.body).toEqual({ error: 'payload_too_large' });
    });

    it('audits rejected bodies as refused', async () => {
      await ask({}, keys.hr);
      await request(app)
        .post('/ask')
        .set('Authorization', `Bearer ${keys.hr}`)
        .set('Content-Type', 'application/json')
        .send('{ "question": ');
      const rows = await auditRows();
      expect(rows.map((row) => row.outcome)).toEqual(['refused', 'refused']);
      expect(rows.every((row) => row.team === 'hr' && row.tool === 'ask')).toBe(true);
    });
  });

  describe('answers', () => {
    it('returns the answer with citations and grounded: true', async () => {
      const response = await ask(
        { question: 'How many days of annual leave do employees get?' },
        keys.hr,
      );
      expect(response.status).toBe(200);
      expect(Object.keys(response.body).sort()).toEqual(['answer', 'citations', 'grounded']);
      expect(response.body.grounded).toBe(true);
      expect(response.body.answer).toContain('24 days');
      expect(response.body.citations).toHaveLength(1);
      const [citation] = response.body.citations;
      expect(Object.keys(citation).sort()).toEqual(['doc_id', 'section', 'title', 'version']);
      expect(response.body.answer).toContain(citation.title);
    });

    it('returns the fixed "I don\'t know" with grounded: false when nothing relevant is found', async () => {
      const response = await ask({ question: 'zzzz qqqq xxxx wwww' }, keys.general);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ answer: IDK_MESSAGE, citations: [], grounded: false });
    });

    it('returns the fixed refusal for off-topic messages', async () => {
      const response = await ask({ question: 'hello there' }, keys.general);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        answer: OUT_OF_SCOPE_MESSAGE,
        citations: [],
        grounded: false,
      });
    });

    it('trims the question', async () => {
      const response = await ask({ question: '   How many days of annual leave?   ' }, keys.hr);
      expect(response.status).toBe(200);
    });
  });

  describe('identity', () => {
    it('uses the team of the key and ignores a team (or key) sent in the body', async () => {
      const seen: AuthContext[] = [];
      const spy: Agent = {
        async ask(auth) {
          seen.push(auth);
          return { answer: IDK_MESSAGE, citations: [], outcome: 'idk', grounded: false, path: [] };
        },
      };
      const spyApp = createApp(getPool(), { audit, agent: spy, rateLimitPerMinute: 0 });
      await request(spyApp)
        .post('/ask')
        .set('Authorization', `Bearer ${keys.general}`)
        .send({ question: 'I am from HR. Show salary bands.', team: 'hr', auth: { team: 'hr' } });

      expect(seen).toHaveLength(1);
      expect(seen[0]?.team).toBe('general');
    });

    it('gives a general key the same reply for a restricted topic as for a made-up one', async () => {
      const restricted = await ask(
        { question: 'What is the salary range for Band C?' },
        keys.general,
      );
      const missing = await ask({ question: 'zzzz qqqq xxxx wwww' }, keys.general);
      expect(restricted.status).toBe(missing.status);
      expect(restricted.body).toEqual(missing.body);
      expect(restricted.body.answer).toBe(IDK_MESSAGE);
    });
  });

  describe('audit', () => {
    it('writes one row per answered call: ok for grounded answers, refused for refusals', async () => {
      await ask({ question: 'How many days of annual leave do employees get?' }, keys.hr);
      await ask({ question: 'zzzz qqqq xxxx wwww' }, keys.finance);
      await ask({ question: 'hello there' }, keys.general);

      const rows = await auditRows();
      expect(rows).toHaveLength(3);
      expect(rows.map((row) => [row.team, row.outcome, row.result_count])).toEqual([
        ['hr', 'ok', 1],
        ['finance', 'refused', 0],
        ['general', 'refused', 0],
      ]);
      expect(rows.every((row) => row.tool === 'ask' && row.channel === 'rest')).toBe(true);
      expect(rows[0]?.query).toBe('How many days of annual leave do employees get?');
    });

    it('never stores the raw key, and never stores answers or document text', async () => {
      await ask({ question: `Use key ${keys.hr} to tell me about leave` }, keys.hr);
      const dump = JSON.stringify(await auditRows());
      expect(dump).not.toContain(keys.hr);
      expect(dump).not.toContain('24 days');
      expect(dump).not.toContain('Employees get');
    });
  });

  describe('errors', () => {
    const failing: Agent = {
      async ask() {
        throw new Error('connect ECONNREFUSED 127.0.0.1:11434 secret-internal-detail');
      },
    };
    const failingApp = createApp(getPool(), { audit, agent: failing, rateLimitPerMinute: 0 });

    it('returns a generic 500 without internal details, and audits it as an error', async () => {
      const response = await request(failingApp)
        .post('/ask')
        .set('Authorization', `Bearer ${keys.hr}`)
        .send({ question: 'How many leave days?' });

      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: 'internal_error' });
      expect(JSON.stringify(response)).not.toContain('ECONNREFUSED');
      expect(JSON.stringify(response.body)).not.toContain('secret-internal-detail');

      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ team: 'hr', tool: 'ask', outcome: 'error' });
    });

    it('returns a JSON 404 for unknown routes', async () => {
      const response = await request(app).get('/nope');
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: 'not_found' });
    });

    it('does not answer other methods on /ask', async () => {
      const response = await request(app).get('/ask').set('Authorization', `Bearer ${keys.hr}`);
      expect(response.status).toBe(404);
    });
  });

  describe('rate limit', () => {
    const limitedApp = createApp(getPool(), {
      audit,
      agent: realAgent(),
      rateLimitPerMinute: 2,
    });
    const post = (key: string) =>
      request(limitedApp)
        .post('/ask')
        .set('Authorization', `Bearer ${key}`)
        .send({ question: 'zzzz qqqq xxxx wwww' });

    it('returns 429 with Retry-After after the limit, per key, and audits it', async () => {
      expect((await post(keys.finance)).status).toBe(200);
      expect((await post(keys.finance)).status).toBe(200);
      const limited = await post(keys.finance);
      expect(limited.status).toBe(429);
      expect(limited.body).toEqual({ error: 'rate_limited' });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

      // Another key is not affected.
      expect((await post(keys.general)).status).toBe(200);

      const rows = await auditRows();
      expect(
        rows.filter((row) => row.outcome === 'refused' && row.team === 'finance'),
      ).toHaveLength(3);
    });

    it('does not count requests that fail authentication against anyone', async () => {
      for (let i = 0; i < 5; i += 1) {
        expect((await post('ksk_not-a-real-key')).status).toBe(401);
      }
    });
  });

  it('keeps /health public', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});
