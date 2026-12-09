import type { RunnableConfig } from '@langchain/core/runnables';
import type { KnowledgeService } from '../services/knowledgeService.js';
import type { AuthContext } from '../shared/types.js';
import type { AgentLlm } from './llm.js';

/** Everything the nodes need from the outside world. Tests pass fakes for these. */
export interface AgentDeps {
  service: Pick<KnowledgeService, 'retrieveChunks'>;
  llm: AgentLlm;
  /** Same threshold the retriever applies (MIN_RELEVANCE). */
  minRelevance: number;
  /** Scores below minRelevance + margin are "borderline" and get an LLM check. */
  borderlineMargin: number;
  /** The query may be rewritten at most this many times (the plan says once). */
  maxRewrites: number;
}

const TEAMS = new Set(['hr', 'finance', 'general']);

/**
 * The caller's identity, read from the run config. It is set by the API after the key has
 * been verified and is never part of the graph state or any prompt.
 */
export function callerOf(config: RunnableConfig): AuthContext {
  const auth = config.configurable?.auth as AuthContext | undefined;
  if (!auth || !TEAMS.has(auth.team)) {
    throw new Error('The agent was run without an authenticated caller.');
  }
  return auth;
}
