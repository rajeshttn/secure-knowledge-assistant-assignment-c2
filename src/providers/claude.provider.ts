import { ChatAnthropic } from '@langchain/anthropic';
import type { Env } from '../config/env.js';
import { ProviderCapabilityError } from '../shared/errors.js';
import type { LlmProvider } from './types.js';

/** Claude provides chat only. Anthropic has no embeddings API. */
export function createClaudeProvider(env: Env): LlmProvider {
  return {
    name: 'claude',
    getChatModel() {
      return new ChatAnthropic({
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.LLM_MODEL,
        temperature: 0,
      });
    },
    getEmbeddings() {
      throw new ProviderCapabilityError(
        'The claude provider does not support embeddings. Set EMBEDDING_PROVIDER to "ollama" or "openai".',
      );
    },
  };
}
