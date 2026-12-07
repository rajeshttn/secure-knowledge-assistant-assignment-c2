import { ChatOllama, OllamaEmbeddings } from '@langchain/ollama';
import type { Env } from '../config/env.js';
import type { ChatModelOptions, LlmProvider } from './types.js';

/** Default provider: everything runs locally through Ollama. */
export function createOllamaProvider(env: Env): LlmProvider {
  return {
    name: 'ollama',
    getChatModel(options: ChatModelOptions = {}) {
      return new ChatOllama({
        baseUrl: env.OLLAMA_BASE_URL,
        model: env.LLM_MODEL,
        temperature: 0,
        ...(options.json ? { format: 'json' } : {}),
      });
    },
    getEmbeddings() {
      return new OllamaEmbeddings({
        baseUrl: env.OLLAMA_BASE_URL,
        model: env.EMBEDDING_MODEL,
      });
    },
  };
}
