import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { z } from 'zod';
import { getChatModel } from '../providers/index.js';

/** One model call: a system prompt and a user prompt in, text out. */
export type AgentLlm = (prompt: { system: string; user: string }) => Promise<string>;

/** The agent's LLM, backed by whichever provider LLM_PROVIDER selects (default: Ollama). */
export async function createChatLlm(): Promise<AgentLlm> {
  const model = await getChatModel({ json: true });
  return async ({ system, user }) => {
    const reply = await model.invoke([new SystemMessage(system), new HumanMessage(user)]);
    return typeof reply.content === 'string'
      ? reply.content
      : reply.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
  };
}

/**
 * Read a JSON object out of model text and validate it. Small models sometimes wrap JSON in
 * prose or code fences, so only the outermost {...} is parsed. Returns null on any problem,
 * and callers pick a safe default.
 */
export function parseModelJson<T>(text: string, schema: z.ZodType<T>): T | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
