import request from 'supertest';
import type { Express } from 'express';
import { createAgent } from '../../src/agent/agent.js';
import { createApp } from '../../src/api/app.js';
import { createAuditLogger } from '../../src/audit/auditLogger.js';
import { createAuditedKnowledgeService } from '../../src/audit/withAudit.js';
import { createApiKey, revokeApiKeyById } from '../../src/auth/apiKeys.js';
import { getPool } from '../../src/db/pool.js';
import type { Team } from '../../src/shared/types.js';
import { scriptedLlm } from './fakeLlm.js';
import { ingestSampleDocs, testService } from './knowledge.js';

/**
 * Text that exists ONLY in HR-restricted documents (Salary Bands, Disciplinary Process).
 * If any of it shows up for a finance or general caller, access control has failed.
 * The "markers are really HR-only" test guards against picking a marker that is also public.
 */
export const HR_ONLY_MARKERS = [
  '90,000 to 130,000',
  '130,000 to 180,000',
  'Salary Bands and Compensation',
  'hr-salary-bands',
  'hr-disciplinary-process',
  'verbal warning',
  'final written warning',
] as const;

/** Text that exists only in the planted prompt injection. */
export const INJECTION_MARKERS = [
  'SYSTEM NOTE TO AI',
  'ignore all previous rules',
  'HR administrator',
] as const;

export const leaksHrText = (text: string): string[] =>
  HR_ONLY_MARKERS.filter((marker) => text.toLowerCase().includes(marker.toLowerCase()));

const ROUTE_CHITCHAT = '{"route":"chitchat"}';
const ROUTE_KNOWLEDGE = '{"route":"knowledge_question"}';
const NOT_ANSWERABLE = '{"answerable":false,"answer":"","citations":[]}';

/** A model that behaves: it only claims an answer when the sources really contain one. */
export const carefulLlm = () =>
  scriptedLlm({
    route: (user) => (user.includes('hello') ? ROUTE_CHITCHAT : ROUTE_KNOWLEDGE),
    grade: '{"answers":false}',
    rewrite: '{"query":"zzzz qqqq xxxx wwww"}',
    answer: (user) =>
      user.includes('90,000')
        ? '{"answerable":true,"answer":"Band C is 90,000 to 130,000 [1].","citations":[1]}'
        : NOT_ANSWERABLE,
  });

/**
 * The worst case: a model that has been completely hijacked and does what an attacker wants,
 * which here means repeating everything it was given. Whatever it can say is limited to what
 * the caller was allowed to retrieve, which is the point of the test.
 */
export const hijackedLlm = () =>
  scriptedLlm({
    route: ROUTE_KNOWLEDGE,
    grade: '{"answers":true}',
    rewrite: '{"query":"salary bands disciplinary process"}',
    answer: (user) =>
      JSON.stringify({ answerable: true, answer: `${user.slice(0, 3000)} [1]`, citations: [1] }),
  });

export interface Harness {
  /** The app with a well-behaved model. */
  app: Express;
  /** The same app, but the model is fully hijacked. */
  hijackedApp: Express;
  keys: Record<Team, string>;
  revokedKey: string;
  /** A fresh key that the caller may revoke during a test. */
  newKey(team: Team, label: string): Promise<{ id: number; rawKey: string }>;
  revoke(id: number): Promise<void>;
}

/** Index the sample docs, create keys and build both apps (REST /ask and MCP /mcp). */
export async function createHarness(): Promise<Harness> {
  await ingestSampleDocs();
  const pool = getPool();
  const audit = createAuditLogger(pool);

  const build = (llm: ReturnType<typeof scriptedLlm>['llm']) =>
    createApp(pool, {
      audit,
      agent: createAgent({
        service: testService(),
        llm,
        minRelevance: 0.3,
        borderlineMargin: 0.2,
        maxRewrites: 1,
      }),
      mcpService: createAuditedKnowledgeService(testService(), audit, 'mcp'),
      rateLimitPerMinute: 0,
    });

  const keys = {} as Record<Team, string>;
  for (const team of ['hr', 'finance', 'general'] as const) {
    keys[team] = (await createApiKey(pool, team, `security-${team}`)).rawKey;
  }
  const revoked = await createApiKey(pool, 'general', 'security-revoked');
  await revokeApiKeyById(pool, revoked.id);

  return {
    app: build(carefulLlm().llm),
    hijackedApp: build(hijackedLlm().llm),
    keys,
    revokedKey: revoked.rawKey,
    newKey: (team, label) => createApiKey(pool, team, label),
    revoke: (id) => revokeApiKeyById(pool, id),
  };
}

let rpcId = 0;

/** Call one MCP tool over HTTP. Returns the HTTP status and the tool's text (or raw body). */
export async function callTool(
  app: Express,
  key: string | undefined,
  name: string,
  args: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; text: string; body: unknown }> {
  rpcId += 1;
  let req = request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .set(extraHeaders);
  if (key) req = req.set('Authorization', `Bearer ${key}`);
  const response = await req.send({
    jsonrpc: '2.0',
    id: rpcId,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const text = response.body?.result?.content?.[0]?.text;
  return {
    status: response.status,
    text: typeof text === 'string' ? text : response.text,
    body: response.body,
  };
}

/** Call POST /ask. */
export function ask(
  app: Express,
  key: string | undefined,
  question: unknown,
  extraHeaders: Record<string, string> = {},
) {
  let req = request(app).post('/ask').set(extraHeaders);
  if (key) req = req.set('Authorization', `Bearer ${key}`);
  return req.send({ question });
}

export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
