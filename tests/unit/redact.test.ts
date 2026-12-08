import { describe, expect, it } from 'vitest';
import { redactQuery } from '../../src/audit/redact.js';

describe('redactQuery', () => {
  it('leaves a normal question untouched', () => {
    expect(redactQuery('How many days of annual leave do I get?')).toBe(
      'How many days of annual leave do I get?',
    );
  });

  it('redacts this app’s own API keys', () => {
    const key = `ksk_${'a1b2c3d4'.repeat(6)}`;
    const result = redactQuery(`my key is ${key} please help`);
    expect(result).toBe('my key is [REDACTED] please help');
    expect(result).not.toContain(key);
  });

  it('redacts Bearer tokens, vendor keys, JWTs and long random tokens', () => {
    const samples = [
      'Authorization: Bearer abc.def-ghi_123',
      'use sk-proj-abcdefghijklmnop1234',
      'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
      'secret 0123456789abcdef0123456789abcdef0123',
    ];
    for (const sample of samples) {
      const result = redactQuery(sample)!;
      expect(result).toContain('[REDACTED]');
      expect(result).not.toMatch(/abc\.def|sk-proj|eyJhbGci|0123456789abcdef/);
    }
  });

  it('collapses newlines, tabs and control characters', () => {
    expect(redactQuery('line one\n\nline\ttwo\u0000end')).toBe('line one line two end');
  });

  it('truncates long text', () => {
    const result = redactQuery('word '.repeat(200), 50)!;
    expect(result.length).toBeLessThanOrEqual(51);
    expect(result.endsWith('…')).toBe(true);
  });

  it('returns null for empty input', () => {
    expect(redactQuery(null)).toBeNull();
    expect(redactQuery(undefined)).toBeNull();
    expect(redactQuery('  \n ')).toBeNull();
  });
});
