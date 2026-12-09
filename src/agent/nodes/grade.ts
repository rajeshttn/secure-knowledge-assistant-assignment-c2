import { z } from 'zod';
import type { AgentDeps } from '../deps.js';
import { parseModelJson } from '../llm.js';
import { GRADE_SYSTEM, questionBlock } from '../prompts.js';
import { formatSources } from '../sources.js';
import type { AgentStateType } from '../state.js';

const gradeSchema = z.object({ answers: z.boolean() });
const BORDERLINE_SOURCES = 3;

/**
 * Check the retrieved content. Mostly deterministic and free:
 *   - nothing retrieved                      -> not relevant
 *   - best score clearly above the threshold -> relevant
 *   - best score only just above it          -> ask the model "do these passages answer it?"
 * An unclear model reply counts as "not relevant", which leads to a rewrite or "I don't know".
 */
export const createGradeNode = (deps: AgentDeps) => async (state: AgentStateType) => {
  const best = state.chunks[0]?.score;
  const path = ['grade_relevance'];

  if (best === undefined || best < deps.minRelevance) return { relevant: false, path };
  if (best >= deps.minRelevance + deps.borderlineMargin) return { relevant: true, path };

  const reply = await deps.llm({
    system: GRADE_SYSTEM,
    user: `${questionBlock(state.question)}\n\nPassages:\n${formatSources(state.chunks.slice(0, BORDERLINE_SOURCES))}`,
  });
  return { relevant: parseModelJson(reply, gradeSchema)?.answers ?? false, path };
};
