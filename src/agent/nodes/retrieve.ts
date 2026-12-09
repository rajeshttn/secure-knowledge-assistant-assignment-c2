import type { RunnableConfig } from '@langchain/core/runnables';
import { callerOf, type AgentDeps } from '../deps.js';
import type { AgentStateType } from '../state.js';

/**
 * Search with the current query. Access control happens inside the service: the caller's
 * team comes from the run config and is applied in SQL, so restricted chunks never get here.
 */
export const createRetrieveNode =
  (deps: AgentDeps) => async (state: AgentStateType, config: RunnableConfig) => {
    const chunks = await deps.service.retrieveChunks(callerOf(config), state.query);
    return { chunks, path: ['retrieve_chunks'] };
  };
