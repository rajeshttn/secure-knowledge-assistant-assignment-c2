import { getEnv } from '../src/config/env.js';

/**
 * Wait until Ollama answers and has the models this app needs. Used by the Docker entrypoint:
 * on the first start the bundled Ollama is still downloading models while the app container
 * is already up. Does nothing when no Ollama model is used (OpenAI / Claude).
 */
const POLL_MS = 5_000;
const REPORT_MS = 30_000;
const TIMEOUT_MS = 45 * 60_000;

const env = getEnv();
const needed = [
  ...(env.LLM_PROVIDER === 'ollama' ? [env.LLM_MODEL] : []),
  ...(env.EMBEDDING_PROVIDER === 'ollama' ? [env.EMBEDDING_MODEL] : []),
];

async function missingModels(): Promise<string[]> {
  const response = await fetch(`${env.OLLAMA_BASE_URL}/api/tags`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Ollama answered HTTP ${response.status}`);
  const body = (await response.json()) as { models?: { name: string }[] };
  const have = new Set((body.models ?? []).map((model) => model.name));
  return needed.filter((model) => !have.has(model) && !have.has(`${model}:latest`));
}

if (needed.length === 0) {
  console.log('No Ollama models needed.');
} else {
  const started = Date.now();
  let lastReport = 0;
  for (;;) {
    let waitingFor: string;
    try {
      const missing = await missingModels();
      if (missing.length === 0) {
        console.log(`Ollama at ${env.OLLAMA_BASE_URL} is ready (${needed.join(', ')}).`);
        break;
      }
      waitingFor = `model(s) still downloading: ${missing.join(', ')}`;
    } catch (error) {
      waitingFor = `no answer yet (${error instanceof Error ? error.message : 'error'})`;
    }

    if (Date.now() - started > TIMEOUT_MS) {
      console.error(`Gave up waiting for Ollama at ${env.OLLAMA_BASE_URL}: ${waitingFor}.`);
      process.exit(1);
    }
    if (Date.now() - lastReport >= REPORT_MS) {
      console.log(`Waiting for Ollama at ${env.OLLAMA_BASE_URL}: ${waitingFor}`);
      lastReport = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
