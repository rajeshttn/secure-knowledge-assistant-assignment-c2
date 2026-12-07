import type { Embeddings } from '@langchain/core/embeddings';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { getEnv, type Env } from '../config/env.js';
import type { ChatModelOptions, LlmProvider } from './types.js';

export type { ChatModelOptions, LlmProvider } from './types.js';

/**
 * Load one provider adapter. Dynamic imports mean a vendor SDK is only loaded
 * when that vendor is selected in config.
 */
export async function loadProvider(name: string, env: Env): Promise<LlmProvider> {
  switch (name) {
    case 'ollama': {
      const { createOllamaProvider } = await import('./ollama.provider.js');
      return createOllamaProvider(env);
    }
    case 'openai': {
      const { createOpenAiProvider } = await import('./openai.provider.js');
      return createOpenAiProvider(env);
    }
    case 'claude': {
      const { createClaudeProvider } = await import('./claude.provider.js');
      return createClaudeProvider(env);
    }
    default:
      throw new Error(`Unknown provider "${name}". Expected one of: ollama, openai, claude.`);
  }
}

/** Chat model for the provider selected by LLM_PROVIDER (default: ollama). */
export async function getChatModel(
  options?: ChatModelOptions,
  env: Env = getEnv(),
): Promise<BaseChatModel> {
  const provider = await loadProvider(env.LLM_PROVIDER, env);
  return provider.getChatModel(options);
}

/** Embeddings for the provider selected by EMBEDDING_PROVIDER (default: ollama). */
export async function getEmbeddings(env: Env = getEnv()): Promise<Embeddings> {
  const provider = await loadProvider(env.EMBEDDING_PROVIDER, env);
  return provider.getEmbeddings();
}

/** Identifier stored next to every vector, e.g. "ollama:nomic-embed-text". */
export function embeddingModelId(env: Env = getEnv()): string {
  return `${env.EMBEDDING_PROVIDER}:${env.EMBEDDING_MODEL}`;
}
