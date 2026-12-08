import { describe, expect, it } from 'vitest';
import { getEnv } from '../../src/config/env.js';
import { createCrossEncoderReranker } from '../../src/retrieval/reranker.js';

/**
 * Runs the REAL cross-encoder. The model (about 90 MB) is downloaded on first use.
 * Skipped automatically when it cannot be loaded (for example, offline).
 */
const env = getEnv();
const reranker = createCrossEncoderReranker(env.RERANKER_MODEL, env.MODELS_CACHE_DIR);

let available = true;
try {
  await reranker.score('warm up', ['warm up']);
} catch {
  available = false;
}

describe.skipIf(!available)('real cross-encoder reranker', () => {
  it('scores a passage that answers the question higher than an unrelated one', async () => {
    const [relevant, unrelated] = await reranker.score('What is the salary range for Band C?', [
      'Band C: salary range 90,000 to 130,000 USD per year.',
      'The office closes on 25 December for Christmas Day.',
    ]);
    expect(relevant).toBeGreaterThan(0.5);
    expect(unrelated).toBeLessThan(relevant!);
    expect(unrelated).toBeLessThan(0.3);
  });

  it('returns scores between 0 and 1, one per passage', async () => {
    const scores = await reranker.score('lost laptop', ['a', 'b', 'c']);
    expect(scores).toHaveLength(3);
    for (const score of scores) {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
    expect(await reranker.score('x', [])).toEqual([]);
  });
});
