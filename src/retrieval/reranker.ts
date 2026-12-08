import { getEnv } from '../config/env.js';

/**
 * A reranker reads the question together with each candidate passage and scores how well
 * the passage answers it (0..1). It is slower but more precise than vector search.
 */
export interface Reranker {
  score(query: string, passages: string[]): Promise<number[]>;
}

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

/**
 * Local cross-encoder (default: Xenova/ms-marco-MiniLM-L-6-v2) running in Node with
 * transformers.js. The model is downloaded once into `cacheDir` and loaded lazily.
 */
export function createCrossEncoderReranker(modelId: string, cacheDir: string): Reranker {
  let loading:
    | Promise<{
        tokenizer: Awaited<ReturnType<typeof loadTokenizer>>;
        model: Awaited<ReturnType<typeof loadModel>>;
      }>
    | undefined;

  async function loadTokenizer() {
    const { AutoTokenizer, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    return AutoTokenizer.from_pretrained(modelId);
  }

  async function loadModel() {
    const { AutoModelForSequenceClassification, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    return AutoModelForSequenceClassification.from_pretrained(modelId);
  }

  const load = () => {
    loading ??= Promise.all([loadTokenizer(), loadModel()]).then(([tokenizer, model]) => ({
      tokenizer,
      model,
    }));
    return loading;
  };

  return {
    async score(query, passages) {
      if (passages.length === 0) return [];
      const { tokenizer, model } = await load();

      const inputs = tokenizer(new Array<string>(passages.length).fill(query), {
        text_pair: passages,
        padding: true,
        truncation: true,
        max_length: 512,
      });
      const output = await model(inputs);
      const logits = Array.from(output.logits.data as Float32Array);
      return logits.map(sigmoid);
    },
  };
}

let defaultReranker: Reranker | undefined;

/** The reranker configured in env. Created once and shared. */
export function getDefaultReranker(): Reranker {
  if (!defaultReranker) {
    const env = getEnv();
    defaultReranker = createCrossEncoderReranker(env.RERANKER_MODEL, env.MODELS_CACHE_DIR);
  }
  return defaultReranker;
}
