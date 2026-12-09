import { z } from 'zod';
import type { AgentDeps } from '../deps.js';
import { parseModelJson } from '../llm.js';
import { questionBlock, REWRITE_SYSTEM } from '../prompts.js';
import type { AgentStateType } from '../state.js';

const rewriteSchema = z.object({ query: z.string().trim().min(1).max(300) });

/**
 * Turn the question into a better search query. `attempts` goes up on every call; the graph's
 * edge (not this prompt) stops a second rewrite. If the model gives nothing usable the
 * original question is searched again, and the attempt still counts.
 */
export const createRewriteNode = (deps: AgentDeps) => async (state: AgentStateType) => {
  const reply = await deps.llm({ system: REWRITE_SYSTEM, user: questionBlock(state.question) });
  const query = parseModelJson(reply, rewriteSchema)?.query ?? state.question;
  return { query, attempts: state.attempts + 1, path: ['rewrite_query'] };
};
