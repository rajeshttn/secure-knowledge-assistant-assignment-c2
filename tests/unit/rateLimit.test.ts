import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { rateLimitByKey } from '../../src/api/rateLimit.js';

const requestFor = (keyId?: number) =>
  ({ caller: keyId === undefined ? undefined : { team: 'hr', keyId, keyPrefix: 'p' } }) as Request;

function fakeResponse() {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
  };
  const api = {
    status(code: number) {
      res.statusCode = code;
      return api;
    },
    set(name: string, value: string) {
      res.headers[name] = value;
      return api;
    },
    json(body: unknown) {
      res.body = body;
      return api;
    },
  };
  return { res, response: api as unknown as Response };
}

describe('rateLimitByKey', () => {
  it('allows up to the limit, then answers 429 with Retry-After', async () => {
    let now = 1_000;
    const limit = rateLimitByKey({ maxPerWindow: 2, now: () => now });
    const next = vi.fn();

    for (let i = 0; i < 2; i += 1) await limit(requestFor(1), fakeResponse().response, next);
    expect(next).toHaveBeenCalledTimes(2);

    now += 10_000;
    const { res, response } = fakeResponse();
    await limit(requestFor(1), response, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('50');
  });

  it('starts a fresh window after a minute and counts each key separately', async () => {
    let now = 0;
    const limit = rateLimitByKey({ maxPerWindow: 1, now: () => now });
    const next = vi.fn();

    await limit(requestFor(1), fakeResponse().response, next);
    await limit(requestFor(2), fakeResponse().response, next);
    expect(next).toHaveBeenCalledTimes(2);

    now = 60_000;
    await limit(requestFor(1), fakeResponse().response, next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('is switched off by 0 and skips unauthenticated requests', async () => {
    const off = rateLimitByKey({ maxPerWindow: 0 });
    const next = vi.fn();
    for (let i = 0; i < 100; i += 1) await off(requestFor(1), fakeResponse().response, next);
    expect(next).toHaveBeenCalledTimes(100);

    const on = rateLimitByKey({ maxPerWindow: 1 });
    await on(requestFor(), fakeResponse().response, next);
    await on(requestFor(), fakeResponse().response, next);
    expect(next).toHaveBeenCalledTimes(102);
  });

  it('calls onLimited for rejected requests only', async () => {
    const onLimited = vi.fn();
    const limit = rateLimitByKey({ maxPerWindow: 1, onLimited });
    const next = vi.fn();
    await limit(requestFor(1), fakeResponse().response, next);
    await limit(requestFor(1), fakeResponse().response, next);
    expect(onLimited).toHaveBeenCalledTimes(1);
  });
});
