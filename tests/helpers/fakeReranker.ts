import type { Reranker } from '../../src/retrieval/reranker.js';

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'of',
  'to',
  'for',
  'in',
  'on',
  'and',
  'or',
  'what',
  'how',
  'do',
  'does',
  'i',
  'my',
  'we',
  'can',
  'be',
  'by',
  'with',
]);

const tokens = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !STOP_WORDS.has(word));

/** Word-overlap "reranker" for tests: the share of query words found in the passage. */
export const fakeReranker: Reranker = {
  async score(query, passages) {
    const wanted = new Set(tokens(query));
    return passages.map((passage) => {
      if (wanted.size === 0) return 0;
      const present = new Set(tokens(passage));
      let hits = 0;
      for (const word of wanted) if (present.has(word)) hits += 1;
      return hits / wanted.size;
    });
  },
};

/** A reranker that returns the same score for everything (to test the threshold). */
export const constantReranker = (value: number): Reranker => ({
  async score(_query, passages) {
    return passages.map(() => value);
  },
});
