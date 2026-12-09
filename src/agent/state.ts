import { Annotation } from '@langchain/langgraph';
import type { RetrievedChunk } from '../retrieval/retrieve.js';
import type { Citation } from '../shared/types.js';

export type Route = 'knowledge_question' | 'chitchat' | 'out_of_scope';

/** How a run ended. Only "answered" is a grounded answer with citations. */
export type Outcome = 'answered' | 'refused' | 'idk';

/** What the answer node produced, before the verify node checks it. */
export interface Draft {
  answerable: boolean;
  answer: string;
  /** Source numbers (1-based) the model says it used. Untrusted until verified. */
  sourceNumbers: number[];
}

/** A state field that simply keeps the newest value written to it. */
function latest<T>(initial: () => T) {
  return Annotation<T>({ reducer: (_previous, next) => next, default: initial });
}

/**
 * Everything the graph remembers between nodes.
 *
 * The caller's identity (AuthContext) is deliberately NOT here. It travels in the run config,
 * so no prompt, model output or state update can read or change it.
 */
export const AgentState = Annotation.Root({
  question: latest(() => ''),
  /** The text used for searching: the question first, the rewritten query after a rewrite. */
  query: latest(() => ''),
  /** How many times the query has been rewritten. */
  attempts: latest(() => 0),
  route: latest<Route | null>(() => null),
  chunks: latest<RetrievedChunk[]>(() => []),
  relevant: latest(() => false),
  draft: latest<Draft | null>(() => null),
  verified: latest(() => false),
  answer: latest(() => ''),
  citations: latest<Citation[]>(() => []),
  outcome: latest<Outcome | null>(() => null),
  /** Names of the nodes that ran, in order. Used for tests, the CLI and debugging. */
  path: Annotation<string[]>({
    reducer: (previous, next) => previous.concat(next),
    default: () => [],
  }),
});

export type AgentStateType = typeof AgentState.State;
