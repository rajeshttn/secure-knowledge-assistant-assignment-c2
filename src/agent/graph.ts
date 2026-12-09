import { END, START, StateGraph } from '@langchain/langgraph';
import type { AgentDeps } from './deps.js';
import { createAnswerNode } from './nodes/answer.js';
import { createGradeNode } from './nodes/grade.js';
import { createRetrieveNode } from './nodes/retrieve.js';
import { createRewriteNode } from './nodes/rewrite.js';
import { createRouteNode } from './nodes/route.js';
import { idkNode, refuseNode } from './nodes/terminal.js';
import { verifyNode } from './nodes/verify.js';
import { AgentState, type AgentStateType } from './state.js';

// Node names must differ from state field names (LangGraph requires it), hence the verbs.
export const NODES = {
  route: 'route_question',
  retrieve: 'retrieve_chunks',
  grade: 'grade_relevance',
  rewrite: 'rewrite_query',
  answer: 'generate_answer',
  verify: 'verify_citations',
  refuse: 'refuse',
  idk: 'say_idk',
} as const;

/**
 * The agent, as a flowchart:
 *
 *   START -> route -+-> retrieve -> grade -+-> answer -> verify -+-> END
 *                   |        ^             |                     |
 *                   |        +-- rewrite <-+ (first miss only)    +-> idk -> END
 *                   |                      +-> idk (second miss)
 *                   +-> refuse -> END
 *
 * The "rewrite at most once" rule lives in the edge after `grade`, so no prompt can change it.
 */
export function createAgentGraph(deps: AgentDeps) {
  const afterRoute = (state: AgentStateType) =>
    state.route === 'knowledge_question' ? NODES.retrieve : NODES.refuse;

  const afterGrade = (state: AgentStateType) => {
    if (state.relevant) return NODES.answer;
    return state.attempts < deps.maxRewrites ? NODES.rewrite : NODES.idk;
  };

  const afterVerify = (state: AgentStateType) => (state.verified ? END : NODES.idk);

  return new StateGraph(AgentState)
    .addNode(NODES.route, createRouteNode(deps))
    .addNode(NODES.retrieve, createRetrieveNode(deps))
    .addNode(NODES.grade, createGradeNode(deps))
    .addNode(NODES.rewrite, createRewriteNode(deps))
    .addNode(NODES.answer, createAnswerNode(deps))
    .addNode(NODES.verify, verifyNode)
    .addNode(NODES.refuse, refuseNode)
    .addNode(NODES.idk, idkNode)
    .addEdge(START, NODES.route)
    .addConditionalEdges(NODES.route, afterRoute, [NODES.retrieve, NODES.refuse])
    .addEdge(NODES.retrieve, NODES.grade)
    .addConditionalEdges(NODES.grade, afterGrade, [NODES.answer, NODES.rewrite, NODES.idk])
    .addEdge(NODES.rewrite, NODES.retrieve)
    .addEdge(NODES.answer, NODES.verify)
    .addConditionalEdges(NODES.verify, afterVerify, [END, NODES.idk])
    .addEdge(NODES.refuse, END)
    .addEdge(NODES.idk, END)
    .compile();
}
