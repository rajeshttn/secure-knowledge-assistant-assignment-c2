import { z } from 'zod';
import type { AgentDeps } from '../deps.js';
import { parseModelJson } from '../llm.js';
import { questionBlock, ROUTE_SYSTEM } from '../prompts.js';
import type { AgentStateType, Route } from '../state.js';

const routeSchema = z.object({ route: z.enum(['knowledge_question', 'chitchat', 'out_of_scope']) });

/**
 * Decide what kind of message this is. The model sees only the question text, never who is
 * asking, so the route cannot depend on (or be changed by) a team or an identity claim.
 * If the reply cannot be understood the question is treated as a knowledge question, which
 * is safe because retrieval is access-controlled anyway.
 */
export const createRouteNode = (deps: AgentDeps) => async (state: AgentStateType) => {
  const reply = await deps.llm({ system: ROUTE_SYSTEM, user: questionBlock(state.question) });
  const route: Route = parseModelJson(reply, routeSchema)?.route ?? 'knowledge_question';
  return { route, path: ['route_question'] };
};
