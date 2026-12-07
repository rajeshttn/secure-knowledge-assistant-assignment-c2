import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import type { Env } from '../config/env.js';
import type { ChatModelOptions, LlmProvider } from './types.js';

export function createOpenAiProvider(env: Env): LlmProvider {
  return {
    name: 'openai',
    getChatModel(options: ChatModelOptions = {}) {
      return new ChatOpenAI({
        apiKey: env.OPENAI_API_KEY,
        model: env.LLM_MODEL,
        temperature: 0,
        ...(options.json ? { modelKwargs: { response_format: { type: 'json_object' } } } : {}),
      });
    },
    getEmbeddings() {
      // text-embedding-3-* models support a "dimensions" option, so we can keep the
      // pgvector column at the same size for every provider.
      return new OpenAIEmbeddings({
        apiKey: env.OPENAI_API_KEY,
        model: env.EMBEDDING_MODEL,
        dimensions: env.EMBEDDING_DIMENSIONS,
      });
    },
  };
}
