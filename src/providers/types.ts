import type { Embeddings } from '@langchain/core/embeddings';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';

export interface ChatModelOptions {
  /** Ask the model to answer with a JSON object when the provider supports it. */
  json?: boolean;
}

/**
 * One adapter per AI vendor. The rest of the app depends only on this interface,
 * so the vendor can be changed with config (LLM_PROVIDER / EMBEDDING_PROVIDER).
 */
export interface LlmProvider {
  readonly name: string;
  getChatModel(options?: ChatModelOptions): BaseChatModel;
  /** Chat-only providers (Claude) throw ProviderCapabilityError. */
  getEmbeddings(): Embeddings;
}
