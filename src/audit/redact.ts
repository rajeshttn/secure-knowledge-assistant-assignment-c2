import { MAX_QUERY_LOG_LENGTH } from '../shared/constants.js';

const REDACTED = '[REDACTED]';

// Order matters: the most specific patterns first.
const SECRET_PATTERNS: RegExp[] = [
  // "Bearer <anything>" as found in copied Authorization headers
  /\bBearer\s+\S+/gi,
  // This app's own key format
  /\bksk_[A-Za-z0-9_-]+/g,
  // Common vendor key shapes (OpenAI "sk-...", Anthropic "sk-ant-...")
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  // JSON web tokens
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  // Any other long random-looking token (hex, base64url)
  /\b[A-Za-z0-9_-]{32,}\b/g,
];

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;

/**
 * Make a user-supplied query safe to store in the audit log:
 * secrets removed, control characters and extra whitespace collapsed, length capped.
 * Returns null for empty input.
 */
export function redactQuery(
  text: string | null | undefined,
  maxLength: number = MAX_QUERY_LOG_LENGTH,
): string | null {
  if (text === null || text === undefined) return null;

  let cleaned = text;
  for (const pattern of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, (match) =>
      /^bearer/i.test(match) ? `Bearer ${REDACTED}` : REDACTED,
    );
  }
  cleaned = cleaned.replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();

  if (cleaned === '') return null;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}
