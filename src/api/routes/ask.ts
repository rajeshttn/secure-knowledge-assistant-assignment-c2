import express, { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import type { Agent, AgentResult } from '../../agent/agent.js';
import type { AuditLogger } from '../../audit/auditLogger.js';
import { withAudit } from '../../audit/withAudit.js';
import { requireApiKey } from '../../auth/authMiddleware.js';
import { rateLimitByKey } from '../rateLimit.js';

export interface AskRouterDeps {
  pool: pg.Pool;
  audit: AuditLogger;
  agent: Agent;
  maxQuestionLength: number;
  /** Requests per key per minute. 0 turns the limit off. */
  rateLimitPerMinute: number;
}

/** Small on purpose: a question is a sentence, not a document. */
const BODY_LIMIT = '16kb';

/**
 * POST /ask  { "question": "..." }
 *   -> { "answer": "...", "citations": [{ doc_id, title, section, version }], "grounded": true }
 *
 * Order matters: authenticate first (so bad keys get a 401 before anything is parsed), then
 * rate limit per key, then parse and validate. The team used for retrieval comes only from
 * the verified key; anything else in the body is ignored.
 */
export function createAskRouter(deps: AskRouterDeps): Router {
  const router = Router();
  /** A rejected request (bad body) is still a call, so it still gets one audit row. */
  const auditRejected = (req: Request) =>
    deps.audit.log({
      team: req.caller?.team ?? null,
      keyPrefix: req.caller?.keyPrefix ?? null,
      channel: 'rest',
      tool: 'ask',
      outcome: 'refused',
    });
  const bodySchema = z.object({ question: z.string().trim().min(1).max(deps.maxQuestionLength) });

  router.post(
    '/',
    requireApiKey(deps.pool, { audit: deps.audit, channel: 'rest', tool: 'ask' }),
    rateLimitByKey({
      maxPerWindow: deps.rateLimitPerMinute,
      onLimited: auditRejected,
    }),
    express.json({ limit: BODY_LIMIT }),
    async (req: Request, res: Response) => {
      const auth = req.caller;
      if (!auth) {
        res.status(401).end();
        return;
      }

      const body = bodySchema.safeParse(req.body ?? {});
      if (!body.success) {
        await auditRejected(req);
        res.status(400).json({
          error: 'invalid_request',
          message: `"question" must be a non-empty string of at most ${deps.maxQuestionLength} characters.`,
        });
        return;
      }
      const { question } = body.data;

      const result = await withAudit<AgentResult>(
        deps.audit,
        { auth, channel: 'rest', tool: 'ask', query: question },
        () => deps.agent.ask(auth, question),
        // "I don't know" and off-topic replies are both refusals; only grounded answers are "ok".
        (answer) => ({
          outcome: answer.grounded ? 'ok' : 'refused',
          resultCount: answer.citations.length,
        }),
      );

      res.json({ answer: result.answer, citations: result.citations, grounded: result.grounded });
    },
  );

  // Malformed JSON or an oversized body: audit it, then let the central error handler reply.
  const auditBodyError: ErrorRequestHandler = async (error, req, _res, next) => {
    // Only body-parser errors: failures inside the agent were already audited by withAudit.
    const type = (error as { type?: unknown } | null)?.type;
    if (req.caller && typeof type === 'string' && type.startsWith('entity.')) {
      await auditRejected(req);
    }
    next(error);
  };
  router.use(auditBodyError);

  return router;
}
