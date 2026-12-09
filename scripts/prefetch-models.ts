import { createCrossEncoderReranker } from '../src/retrieval/reranker.js';

/**
 * Download the reranker model into MODELS_CACHE_DIR and run one scoring pass.
 * Used by the Dockerfile at build time so the container works without internet access later.
 */
const modelId = process.env.RERANKER_MODEL || 'Xenova/ms-marco-MiniLM-L-6-v2';
const cacheDir = process.env.MODELS_CACHE_DIR || '.cache/models';

try {
  const reranker = createCrossEncoderReranker(modelId, cacheDir);
  const [score] = await reranker.score('warm up', ['model download check']);
  console.log(`Reranker ${modelId} ready in ${cacheDir} (test score ${score?.toFixed(3)}).`);
} catch (error) {
  console.error('Model download failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
