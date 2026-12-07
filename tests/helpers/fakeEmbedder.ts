import { createHash } from 'node:crypto';
import type { Embedder } from '../../src/ingestion/embedder.js';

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

/**
 * Deterministic "bag of words" embedder for tests. Texts that share words get similar
 * vectors, so search tests do not need a running Ollama.
 */
export function fakeVector(text: string, dimensions = 768): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const word of words) {
    if (STOP_WORDS.has(word)) continue;
    const digest = createHash('sha256').update(word).digest();
    const slot = digest.readUInt16BE(0) % dimensions;
    vector[slot] = (vector[slot] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

export const fakeEmbedder: Embedder = {
  async embedDocuments(texts) {
    return texts.map((text) => fakeVector(text));
  },
  async embedQuery(text) {
    return fakeVector(text);
  },
};
