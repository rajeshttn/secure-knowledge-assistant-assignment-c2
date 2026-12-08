import type { AuditOutcome, AuditTool, AuthContext, Channel } from '../shared/types.js';
import type { AuditLogger } from './auditLogger.js';
import type { KnowledgeService } from '../services/knowledgeService.js';

export interface AuditMeta {
  auth: AuthContext;
  channel: Channel;
  tool: AuditTool;
  query?: string | null;
}

export interface AuditClassification {
  outcome: AuditOutcome;
  resultCount?: number;
}

/**
 * Run `task`, then write exactly one audit row: the outcome from `classify` on success,
 * or "error" (and rethrow) on failure. Latency is measured around the task.
 */
export async function withAudit<T>(
  audit: AuditLogger,
  meta: AuditMeta,
  task: () => Promise<T>,
  classify: (result: T) => AuditClassification,
): Promise<T> {
  const started = performance.now();
  const write = (classification: AuditClassification) =>
    audit.log({
      team: meta.auth.team,
      keyPrefix: meta.auth.keyPrefix,
      channel: meta.channel,
      tool: meta.tool,
      query: meta.query,
      outcome: classification.outcome,
      resultCount: classification.resultCount,
      latencyMs: performance.now() - started,
    });

  let result: T;
  try {
    result = await task();
  } catch (error) {
    await write({ outcome: 'error' });
    throw error;
  }
  await write(classify(result));
  return result;
}

/**
 * Wrap the knowledge service so every public tool call is audited.
 * `retrieveChunks` (used inside the agent) is not logged on its own: the agent call
 * (POST /ask) is logged once as a whole.
 *
 * "Restricted" and "missing" sections are both logged as "no_results", so the audit log
 * does not become a way to tell them apart either.
 */
export function createAuditedKnowledgeService(
  service: KnowledgeService,
  audit: AuditLogger,
  channel: Channel,
): KnowledgeService {
  return {
    retrieveChunks: (auth, query) => service.retrieveChunks(auth, query),

    searchKnowledge: (auth, query) =>
      withAudit(
        audit,
        { auth, channel, tool: 'search_knowledge', query },
        () => service.searchKnowledge(auth, query),
        (results) => ({
          outcome: results.length > 0 ? 'ok' : 'no_results',
          resultCount: results.length,
        }),
      ),

    getDocumentSection: (auth, docId, sectionId) =>
      withAudit(
        audit,
        { auth, channel, tool: 'get_document_section', query: `${docId} / ${sectionId}` },
        () => service.getDocumentSection(auth, docId, sectionId),
        (section) => ({
          outcome: section ? 'ok' : 'no_results',
          resultCount: section ? 1 : 0,
        }),
      ),

    listSources: (auth) =>
      withAudit(
        audit,
        { auth, channel, tool: 'list_sources' },
        () => service.listSources(auth),
        (sources) => ({
          outcome: sources.length > 0 ? 'ok' : 'no_results',
          resultCount: sources.length,
        }),
      ),
  };
}
