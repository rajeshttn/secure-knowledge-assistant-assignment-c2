import {
  ANSWER_SYSTEM,
  GRADE_SYSTEM,
  REWRITE_SYSTEM,
  ROUTE_SYSTEM,
} from '../../src/agent/prompts.js';
import type { AgentLlm } from '../../src/agent/llm.js';

type Step = 'route' | 'grade' | 'rewrite' | 'answer';
type Reply = string | ((user: string) => string);

const SYSTEM_TO_STEP = new Map<string, Step>([
  [ROUTE_SYSTEM, 'route'],
  [GRADE_SYSTEM, 'grade'],
  [REWRITE_SYSTEM, 'rewrite'],
  [ANSWER_SYSTEM, 'answer'],
]);

export interface ScriptedLlm {
  llm: AgentLlm;
  /** Every prompt sent, in order. */
  calls: { step: Step; system: string; user: string }[];
  count: (step: Step) => number;
}

/**
 * A fake model for tests: it recognises which node is calling (by the system prompt) and
 * returns the scripted reply for that step. Steps without a script fail the test loudly.
 */
export function scriptedLlm(script: Partial<Record<Step, Reply>>): ScriptedLlm {
  const calls: ScriptedLlm['calls'] = [];
  const llm: AgentLlm = async ({ system, user }) => {
    const step = SYSTEM_TO_STEP.get(system);
    if (!step) throw new Error('Unknown system prompt in test');
    calls.push({ step, system, user });
    const reply = script[step];
    if (reply === undefined) throw new Error(`Unexpected LLM call for step "${step}"`);
    return typeof reply === 'function' ? reply(user) : reply;
  };
  return { llm, calls, count: (step) => calls.filter((call) => call.step === step).length };
}
