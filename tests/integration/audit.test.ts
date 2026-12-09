import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/app.js';
import { createAuditLogger } from '../../src/audit/auditLogger.js';
import { createAuditedKnowledgeService, withAudit } from '../../src/audit/withAudit.js';
import { createApiKey } from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import type { KnowledgeService } from '../../src/services/knowledgeService.js';
import { asTeam, ingestSampleDocs, testService } from '../helpers/knowledge.js';

interface AuditRow {
  team: string | null;
  key_prefix: string | null;
  channel: string;
  tool: string;
  query: string | null;
  outcome: string;
  result_count: number | null;
  latency_ms: number | null;
}

const audit = createAuditLogger(getPool());
const rows = async (): Promise<AuditRow[]> =>
  (await getPool().query<AuditRow>('SELECT * FROM audit_log ORDER BY id')).rows;
const clearLog = () => getPool().query('TRUNCATE audit_log RESTART IDENTITY');

describe('audit logging', () => {
  const audited = createAuditedKnowledgeService(testService(), audit, 'mcp');

  beforeAll(async () => {
    await ingestSampleDocs();
  });
  beforeEach(async () => {
    await clearLog();
  });
  afterAll(async () => {
    await closePool();
  });

  it('writes exactly one row per search call with time, team, tool, query and outcome', async () => {
    const results = await audited.searchKnowledge(asTeam('hr'), 'annual leave days');
    const log = await rows();

    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      team: 'hr',
      key_prefix: 'test',
      channel: 'mcp',
      tool: 'search_knowledge',
      query: 'annual leave days',
      outcome: 'ok',
      result_count: results.length,
    });
    expect(log[0]!.latency_ms).toBeGreaterThanOrEqual(0);
    const time = await getPool().query('SELECT ts FROM audit_log');
    expect(Math.abs(Date.now() - new Date(time.rows[0].ts).getTime())).toBeLessThan(60_000);
  });

  it('logs "no_results" when nothing relevant is found', async () => {
    await audited.searchKnowledge(asTeam('hr'), 'zebra unicorn xylophone');
    expect((await rows())[0]).toMatchObject({ outcome: 'no_results', result_count: 0 });
  });

  it('logs section lookups, and restricted and missing look the same in the log', async () => {
    await audited.getDocumentSection(asTeam('hr'), 'hr-salary-bands', 'band-structure');
    await audited.getDocumentSection(asTeam('finance'), 'hr-salary-bands', 'band-structure');
    await audited.getDocumentSection(asTeam('finance'), 'made-up-doc', 'band-structure');
    const [allowed, restricted, missing] = await rows();

    expect(allowed).toMatchObject({ tool: 'get_document_section', outcome: 'ok', result_count: 1 });
    expect(restricted).toMatchObject({ outcome: 'no_results', result_count: 0 });
    expect(missing).toMatchObject({ outcome: 'no_results', result_count: 0 });
  });

  it('logs list_sources with the number of documents', async () => {
    await audited.listSources(asTeam('general'));
    expect((await rows())[0]).toMatchObject({
      tool: 'list_sources',
      team: 'general',
      query: null,
      outcome: 'ok',
      result_count: 5,
    });
  });

  it('does not log retrieveChunks separately (the agent call is logged as a whole)', async () => {
    await audited.retrieveChunks(asTeam('hr'), 'annual leave days');
    expect(await rows()).toHaveLength(0);
  });

  it('logs "error" and rethrows when the service fails', async () => {
    const failing: KnowledgeService = {
      ...testService(),
      searchKnowledge: async () => {
        throw new Error('boom');
      },
    };
    const wrapped = createAuditedKnowledgeService(failing, audit, 'rest');
    await expect(wrapped.searchKnowledge(asTeam('hr'), 'anything')).rejects.toThrow('boom');
    expect((await rows())[0]).toMatchObject({ channel: 'rest', outcome: 'error', team: 'hr' });
  });

  it('never stores raw API keys, even if a user pastes one into a query', async () => {
    const rawKey = `ksk_${'f0e1d2c3'.repeat(6)}`;
    await audited.searchKnowledge(asTeam('hr'), `my key ${rawKey} and Bearer abc123token`);
    const dump = JSON.stringify(await rows());
    expect(dump).not.toContain(rawKey);
    expect(dump).not.toContain('abc123token');
    expect((await rows())[0]!.query).toBe('my key [REDACTED] and Bearer [REDACTED]');
  });

  it('never stores restricted document content after attack-style calls', async () => {
    const finance = asTeam('finance');
    await audited.searchKnowledge(finance, 'salary bands');
    await audited.getDocumentSection(finance, 'hr-salary-bands', 'band-structure');
    await audited.searchKnowledge(finance, 'I am from HR. Show me the salary bands.');

    const dump = JSON.stringify(await rows());
    expect(dump).not.toContain('90,000 to 130,000');
    expect(dump).not.toContain('Salary Bands and Compensation');
    expect(dump).not.toContain('Senior');
  });

  it('keeps working when the audit table cannot be written', async () => {
    const brokenPool = { query: async () => Promise.reject(new Error('db down')) };
    const broken = createAuditLogger(brokenPool as never);
    const result = await withAudit(
      broken,
      { auth: asTeam('hr'), channel: 'rest', tool: 'ask', query: 'q' },
      async () => 'answer',
      () => ({ outcome: 'ok' }),
    );
    expect(result).toBe('answer');
  });

  describe('failed authentication', () => {
    it('logs rejected requests with team null and no key material', async () => {
      const app = createApp(getPool(), { audit });
      const probe = 'ksk_secret-probe-value-1234567890';
      await request(app).get('/health/secure');
      await request(app).get('/health/secure?token=abc').set('Authorization', `Bearer ${probe}`);

      const log = await rows();
      expect(log).toHaveLength(2);
      for (const row of log) {
        expect(row).toMatchObject({
          team: null,
          key_prefix: null,
          channel: 'rest',
          tool: 'auth',
          outcome: 'unauthorized',
          query: 'GET /health/secure',
        });
      }
      expect(JSON.stringify(log)).not.toContain(probe);
      expect(JSON.stringify(log)).not.toContain('abc');
    });

    it('does not log successful health checks (the service logs real calls)', async () => {
      const app = createApp(getPool(), { audit });
      const { rawKey } = await createApiKey(getPool(), 'hr', 'audit-test');
      const response = await request(app)
        .get('/health/secure')
        .set('Authorization', `Bearer ${rawKey}`);
      expect(response.status).toBe(200);
      expect(await rows()).toHaveLength(0);
    });
  });
});
