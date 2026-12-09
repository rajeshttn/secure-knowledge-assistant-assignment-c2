import { getEnv } from '../config/env.js';
import { getKnowledgeService } from '../services/knowledgeService.js';
import type { AuthContext, Citation } from '../shared/types.js';
import type { AgentDeps } from './deps.js';
import { createAgentGraph } from './graph.js';
import { createChatLlm } from './llm.js';
import type { Outcome } from './state.js';

export interface AgentResult {
  answer: string;
  citations: Citation[];
  /** "answered" = grounded with citations, "idk" = not in your documents, "refused" = off-topic. */
  outcome: Outcome;
  grounded: boolean;
  /** Nodes that ran, in order. */
  path: string[];
}

export interface Agent {
  /** Answer one question for one verified caller. */
  ask(auth: AuthContext, question: string): Promise<AgentResult>;
}

/** The only entry point to the graph: the caller goes in the run config, the question in state. */
export function createAgent(deps: AgentDeps): Agent {
  const graph = createAgentGraph(deps);

  return {
    async ask(auth, question) {
      const text = question.trim();
      const result = await graph.invoke(
        { question: text, query: text },
        { configurable: { auth } },
      );
      const outcome = result.outcome ?? 'idk';
      return {
        answer: result.answer,
        citations: result.citations,
        outcome,
        grounded: outcome === 'answered',
        path: result.path,
      };
    },
  };
}

let defaultAgent: Promise<Agent> | undefined;

/** The agent wired to the real knowledge service and the configured chat model. */
export function getAgent(): Promise<Agent> {
  defaultAgent ??= (async () => {
    const env = getEnv();
    return createAgent({
      service: await getKnowledgeService(),
      llm: await createChatLlm(),
      minRelevance: env.MIN_RELEVANCE,
      borderlineMargin: env.BORDERLINE_MARGIN,
      maxRewrites: 1,
    });
  })();
  return defaultAgent;
}
