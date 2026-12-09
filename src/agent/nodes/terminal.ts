import { IDK_MESSAGE, OUT_OF_SCOPE_MESSAGE } from '../../shared/constants.js';

/**
 * The two fixed endings. No model call and no variable text: the same words every time,
 * so "restricted", "missing" and "not in the documents" are indistinguishable to the caller.
 */
export const refuseNode = () => ({
  answer: OUT_OF_SCOPE_MESSAGE,
  citations: [],
  outcome: 'refused' as const,
  path: ['refuse'],
});

export const idkNode = () => ({
  answer: IDK_MESSAGE,
  citations: [],
  outcome: 'idk' as const,
  path: ['say_idk'],
});
