import { describe, expect, it } from 'vitest';
import { getEnv } from '../../src/config/env.js';
import { getDefaultEmbedder } from '../../src/ingestion/embedder.js';

/**
 * Smoke test against the REAL embedding model (Ollama by default).
 * It is skipped automatically when Ollama is not reachable.
 */
async function embeddingServiceIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${getEnv().OLLAMA_BASE_URL}/api/version`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

const available = getEnv().EMBEDDING_PROVIDER !== 'ollama' || (await embeddingServiceIsUp());

const cosine = (a: number[], b: number[]): number => {
  const dot = a.reduce((sum, value, i) => sum + value * b[i]!, 0);
  const norm = (v: number[]) => Math.sqrt(v.reduce((sum, value) => sum + value * value, 0));
  return dot / (norm(a) * norm(b));
};

describe.skipIf(!available)('real embedding model', () => {
  it('returns 768-dimension vectors and ranks similar meanings higher', async () => {
    const embedder = await getDefaultEmbedder();
    const [query, related, unrelated] = await embedder.embedDocuments([
      'How many vacation days do employees get each year?',
      'Full-time employees receive 24 days of paid annual leave per calendar year.',
      'The data centre firewall must be patched every quarter.',
    ]);

    expect(query).toHaveLength(768);
    expect(cosine(query!, related!)).toBeGreaterThan(cosine(query!, unrelated!));
  });
});
