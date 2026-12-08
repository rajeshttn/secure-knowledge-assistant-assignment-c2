import { describe, expect, it } from 'vitest';
import { extractApiKey } from '../../src/auth/authMiddleware.js';

describe('extractApiKey', () => {
  it('reads a Bearer token', () => {
    expect(extractApiKey({ authorization: 'Bearer ksk_abc' })).toBe('ksk_abc');
  });

  it('accepts the Bearer scheme in any case and extra spaces', () => {
    expect(extractApiKey({ authorization: 'bearer   ksk_abc ' })).toBe('ksk_abc');
  });

  it('falls back to the x-api-key header', () => {
    expect(extractApiKey({ 'x-api-key': ' ksk_abc ' })).toBe('ksk_abc');
  });

  it('prefers Authorization over x-api-key', () => {
    expect(extractApiKey({ authorization: 'Bearer first', 'x-api-key': 'second' })).toBe('first');
  });

  it.each([
    ['no headers', {}],
    ['empty bearer', { authorization: 'Bearer ' }],
    ['wrong scheme', { authorization: 'Basic dXNlcjpwYXNz' }],
    ['token with spaces', { authorization: 'Bearer two words' }],
    ['blank x-api-key', { 'x-api-key': '   ' }],
  ])('returns undefined for %s', (_name, headers) => {
    expect(extractApiKey(headers)).toBeUndefined();
  });
});
