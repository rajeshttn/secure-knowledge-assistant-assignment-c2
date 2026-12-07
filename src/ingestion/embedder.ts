import type { Embeddings } from '@langchain/core/embeddings';
import { getEnv } from '../config/env.js';
import { getEmbeddings } from '../providers/index.js';

const BATCH_SIZE = 16;
const MAX_ATTEMPTS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry<T>(task: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS) await sleep(500 * attempt);
    }
  }
  throw new Error(
    `${label} failed after ${MAX_ATTEMPTS} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

function assertDimensions(vector: number[], expected: number): void {
  if (vector.length !== expected) {
    throw new Error(
      `Embedding has ${vector.length} dimensions but the database expects ${expected}. ` +
        'Check EMBEDDING_MODEL / EMBEDDING_DIMENSIONS.',
    );
  }
}

export interface Embedder {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

/** Wrap a LangChain Embeddings instance with batching, retry and dimension checks. */
export function createEmbedder(embeddings: Embeddings, dimensions: number): Embedder {
  return {
    async embedDocuments(texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += BATCH_SIZE) {
        const batch = texts.slice(start, start + BATCH_SIZE);
        const result = await withRetry(() => embeddings.embedDocuments(batch), 'Embedding batch');
        for (const vector of result) assertDimensions(vector, dimensions);
        vectors.push(...result);
      }
      return vectors;
    },
    async embedQuery(text) {
      const vector = await withRetry(() => embeddings.embedQuery(text), 'Embedding query');
      assertDimensions(vector, dimensions);
      return vector;
    },
  };
}

let defaultEmbedder: Embedder | undefined;

/** The embedder for the provider selected in config. Created once. */
export async function getDefaultEmbedder(): Promise<Embedder> {
  if (!defaultEmbedder) {
    const env = getEnv();
    defaultEmbedder = createEmbedder(await getEmbeddings(env), env.EMBEDDING_DIMENSIONS);
  }
  return defaultEmbedder;
}

export function resetDefaultEmbedder(): void {
  defaultEmbedder = undefined;
}
