/**
 * Fixed user-facing messages.
 *
 * These are constants on purpose: "restricted" and "missing" must produce the
 * exact same bytes, and the messages must never include the requested ID or title.
 */
export const IDK_MESSAGE = "I don't know based on the documents available to you.";

export const NOT_FOUND_MESSAGE = 'Not found.';

export const OUT_OF_SCOPE_MESSAGE =
  'I can only answer questions about company policies and documents available to you.';

export const UNAUTHORIZED_BODY = { error: 'unauthorized' } as const;

export const MAX_QUERY_LOG_LENGTH = 300;
