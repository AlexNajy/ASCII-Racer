import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refusedByAuth } from './dailyBackend.ts';
import { AUTH_TIMEOUT_MS, browserBackend } from './dailyBackendBrowser.ts';

// The real supabase-js against a fake auth server: what the page's sign-in does when a refresh fails.

const URL_BASE = 'http://auth.test';
const HOUR_S = 3600;

type RefreshAnswer = 'refused' | 'offline' | 'error' | 'rateLimited';

function fakeAuthServer(refresh: RefreshAnswer) {
  const requests: string[] = [];
  let signUps = 0;
  const reply = (status: number, body: unknown) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const session = () => {
    signUps++;
    const id = `user-${signUps}`;
    return {
      access_token: `access-${signUps}`,
      refresh_token: `refresh-${signUps}`,
      token_type: 'bearer',
      expires_in: HOUR_S,
      expires_at: Math.floor(Date.now() / 1000) + HOUR_S, // not expired: auth-js keeps such a session after a failed refresh
      user: { id, aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: '2026-12-06T00:00:00Z' },
    };
  };
  const fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/auth/v1/signup') return reply(200, session());
    if (url.pathname === '/auth/v1/token') {
      if (refresh === 'offline') throw new TypeError('Failed to fetch');
      if (refresh === 'error') return reply(503, { code: 'unexpected_failure', message: 'down' });
      if (refresh === 'rateLimited') return reply(429, { error_code: 'over_request_rate_limit', msg: 'slow down' });
      return reply(400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
    }
    if (url.pathname === '/auth/v1/logout') return reply(403, { error_code: 'session_not_found', msg: 'gone' });
    return reply(404, { msg: 'not here' });
  };
  return { fetch, requests, signUps: () => signUps };
}

const stored = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};

beforeEach(() => {
  stored.clear();
  vi.stubGlobal('window', { localStorage });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function storedTokens(): string {
  return [...stored.values()].join('\n');
}

describe("the page's sign-in", () => {
  it('drops a session the auth server refuses to refresh and signs in afresh, also out of storage', async () => {
    const server = fakeAuthServer('refused');
    vi.stubGlobal('fetch', server.fetch);
    const backend = browserBackend({ url: URL_BASE, key: 'publishable' });
    expect(await backend.auth.token()).toBe('access-1');
    expect(storedTokens()).toContain('access-1');
    expect(await backend.auth.refresh()).toBeNull(); // the server said 401 to access-1
    expect(storedTokens()).not.toContain('access-1');
    expect(await backend.auth.token()).toBe('access-2');
    expect(server.signUps()).toBe(2);
    expect(storedTokens()).toContain('access-2');
    expect(storedTokens()).not.toContain('refresh-1');
  });

  for (const answer of ['offline', 'error', 'rateLimited'] as const) {
    it(`keeps the session when the refresh fails without the auth server refusing it (${answer})`, async () => {
      const server = fakeAuthServer(answer);
      vi.stubGlobal('fetch', server.fetch);
      const backend = browserBackend({ url: URL_BASE, key: 'publishable' });
      expect(await backend.auth.token()).toBe('access-1');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // auth-js retries an offline or failing refresh with waits
      const refreshed = backend.auth.refresh();
      await vi.advanceTimersByTimeAsync(3 * AUTH_TIMEOUT_MS);
      expect(await refreshed).toBeNull();
      expect(await backend.auth.token()).toBe('access-1');
      expect(server.signUps()).toBe(1);
      expect(storedTokens()).toContain('access-1');
      expect(server.requests.some((path) => path.startsWith('/auth/v1/token'))).toBe(true);
      expect(server.requests.some((path) => path.startsWith('/auth/v1/logout'))).toBe(false);
    });
  }
});

describe('a refusal of the auth server', () => {
  it('is an auth API error or a missing session with a 4xx, but a timeout or a rate limit', () => {
    expect(refusedByAuth({ name: 'AuthApiError', status: 400 })).toBe(true);
    expect(refusedByAuth({ name: 'AuthApiError', status: 403 })).toBe(true);
    expect(refusedByAuth({ name: 'AuthSessionMissingError', status: 400 })).toBe(true);
    for (const error of [
      null,
      undefined,
      'AuthApiError',
      { name: 'AuthApiError', status: 429 },
      { name: 'AuthApiError', status: 408 },
      { name: 'AuthApiError', status: 500 },
      { name: 'AuthRetryableFetchError', status: 0 },
      { name: 'AuthRetryableFetchError', status: 503 },
      { name: 'AuthUnknownError', status: 404 },
      { name: 'AuthRefreshDiscardedError', status: 409 },
      { name: 'AuthApiError' },
    ]) {
      expect(refusedByAuth(error)).toBe(false);
    }
  });
});
