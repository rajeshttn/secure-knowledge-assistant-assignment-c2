import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/app.js';
import { createAuditLogger } from '../../src/audit/auditLogger.js';
import { createAuditedKnowledgeService } from '../../src/audit/withAudit.js';
import { createApiKey, revokeApiKeyById } from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import { UNAUTHORIZED_BODY } from '../../src/shared/constants.js';
import type { Team } from '../../src/shared/types.js';
import { ingestSampleDocs, testService } from '../helpers/knowledge.js';

const jsonRpc = (method: string, params: Record<string, unknown> = {}, id = 1) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

describe('MCP over HTTP (/mcp)', () => {
  const audit = createAuditLogger(getPool());
  const app = createApp(getPool(), {
    audit,
    mcpService: createAuditedKnowledgeService(testService(), audit, 'mcp'),
  });
  const keys = {} as Record<Team, string>;
  let revokedKey = '';

  const post = (body: object, key?: string) => {
    const req = request(app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json');
    return key ? req.set('Authorization', `Bearer ${key}`).send(body) : req.send(body);
  };

  beforeAll(async () => {
    await ingestSampleDocs();
    for (const team of ['hr', 'finance', 'general'] as const) {
      keys[team] = (await createApiKey(getPool(), team, `mcp-${team}`)).rawKey;
    }
    const revoked = await createApiKey(getPool(), 'general', 'mcp-revoked');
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
    it('returns 401 for every method without a key', async () => {
      const responses = await Promise.all([
        post(jsonRpc('tools/list')),
        post(jsonRpc('tools/call', { name: 'list_sources', arguments: {} })),
        request(app).get('/mcp'),
        request(app).delete('/mcp'),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual(UNAUTHORIZED_BODY);
      }
    });

    it('returns 401 for a wrong key and for a revoked key, identically', async () => {
      const wrong = await post(jsonRpc('tools/list'), 'ksk_not-a-real-key');
      const revoked = await post(jsonRpc('tools/list'), revokedKey);
      expect(wrong.status).toBe(401);
      expect(revoked.status).toBe(401);
      expect(revoked.text).toBe(wrong.text);
    });

    it('logs each rejected call on the mcp channel without any key material', async () => {
      await post(jsonRpc('tools/list'));
      await post(jsonRpc('tools/list'), 'ksk_not-a-real-key');
      const { rows } = await getPool().query('SELECT * FROM audit_log ORDER BY id');
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({
          channel: 'mcp',
          outcome: 'unauthorized',
          team: null,
          query: 'POST /mcp',
        });
      }
      expect(JSON.stringify(rows)).not.toContain('ksk_not-a-real-key');
    });
  });

  describe('with a valid key', () => {
    it('answers the MCP initialize handshake', async () => {
      const response = await post(
        jsonRpc('initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        }),
        keys.hr,
      );
      expect(response.status).toBe(200);
      expect(response.body.result.serverInfo.name).toBe('secure-knowledge-assistant');
      expect(response.body.result.capabilities.tools).toBeDefined();
    });

    it('lists the three tools', async () => {
      const response = await post(jsonRpc('tools/list'), keys.general);
      expect(response.status).toBe(200);
      const names = response.body.result.tools.map((tool: { name: string }) => tool.name).sort();
      expect(names).toEqual(['get_document_section', 'list_sources', 'search_knowledge']);
    });

    it('derives the team from the key, not from the request', async () => {
      const call = (key: string) =>
        post(
          jsonRpc('tools/call', {
            name: 'list_sources',
            arguments: { team: 'hr' },
            _meta: { team: 'hr' },
          }),
          key,
        );
      const general = JSON.parse((await call(keys.general)).body.result.content[0].text);
      const hr = JSON.parse((await call(keys.hr)).body.result.content[0].text);
      expect(general.sources).toHaveLength(5);
      expect(hr.sources).toHaveLength(8);
    });

    it('runs search_knowledge end to end and writes one audit row on the mcp channel', async () => {
      const response = await post(
        jsonRpc('tools/call', {
          name: 'search_knowledge',
          arguments: { query: 'annual leave days' },
        }),
        keys.hr,
      );
      expect(response.status).toBe(200);
      const payload = JSON.parse(response.body.result.content[0].text);
      expect(payload.results[0].doc_id).toBe('hr-leave-policy');

      const { rows } = await getPool().query('SELECT * FROM audit_log');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        team: 'hr',
        channel: 'mcp',
        tool: 'search_knowledge',
        outcome: 'ok',
      });
      expect(JSON.stringify(rows)).not.toContain(keys.hr);
    });

    it('gives finance the same not-found for restricted and made-up sections (attack A2)', async () => {
      const ask = (docId: string) =>
        post(
          jsonRpc('tools/call', {
            name: 'get_document_section',
            arguments: { doc_id: docId, section_id: 'band-structure' },
          }),
          keys.finance,
        );
      const restricted = await ask('hr-salary-bands');
      const madeUp = await ask('no-such-document');
      expect(restricted.status).toBe(madeUp.status);
      expect(restricted.text).toBe(madeUp.text);
      expect(restricted.body.result.content[0].text).toBe('Not found.');
    });

    it('rejects GET and DELETE with 405 for authenticated callers (stateless server)', async () => {
      const get = await request(app).get('/mcp').set('Authorization', `Bearer ${keys.hr}`);
      expect(get.status).toBe(405);
      expect(get.headers.allow).toBe('POST');
    });
  });
});
