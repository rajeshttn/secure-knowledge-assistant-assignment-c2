import { z } from 'zod';
import type { AgentDeps } from '../deps.js';
import { parseModelJson } from '../llm.js';
import { ANSWER_SYSTEM, questionBlock } from '../prompts.js';
import { formatSources } from '../sources.js';
import type { AgentStateType, Draft } from '../state.js';

const answerSchema = z.object({
  answerable: z.boolean(),
  answer: z.string(),
  citations: z.array(z.coerce.number()).default([]),
});

/**
 * Write a draft answer from the numbered sources. The draft is not trusted yet: the verify
 * node decides whether it becomes the final answer.
 */
export const createAnswerNode = (deps: AgentDeps) => async (state: AgentStateType) => {
  const reply = await deps.llm({
    system: ANSWER_SYSTEM,
    user: `${questionBlock(state.question)}\n\nSources:\n${formatSources(state.chunks)}`,
  });
  const parsed = parseModelJson(reply, answerSchema);
  const draft: Draft | null = parsed && {
    answerable: parsed.answerable,
    answer: parsed.answer,
    sourceNumbers: parsed.citations,
  };
  return { draft, path: ['generate_answer'] };
};
