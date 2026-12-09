import { finalizeAnswer } from '../sources.js';
import type { AgentStateType } from '../state.js';

/**
 * The citation guard. Keeps the draft only if it cites sources that this run really
 * retrieved. Citation details are rebuilt from the retrieved chunks, never from model text.
 */
export const verifyNode = (state: AgentStateType) => {
  const final = state.draft && finalizeAnswer(state.draft, state.chunks);
  const path = ['verify_citations'];
  if (!final) return { verified: false, path };
  return {
    verified: true,
    answer: final.answer,
    citations: final.citations,
    outcome: 'answered' as const,
    path,
  };
};
