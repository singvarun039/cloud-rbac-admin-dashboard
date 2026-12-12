import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/api/client';
import {
  clearTokens,
  registerLogoutHandler,
  registerRefreshHandler,
  setAccessToken,
} from '../../src/auth/tokenStore';

type Handler = (config: InternalAxiosRequestConfig) => AxiosResponse | AxiosError;

const originalAdapter = api.defaults.adapter;
let calls: InternalAxiosRequestConfig[] = [];

// Routes every request through a scripted handler instead of the network.
function useAdapter(handler: Handler) {
  api.defaults.adapter = async (config) => {
    calls.push(config);
    const result = handler(config);
    if (result instanceof AxiosError) throw result;
    return result;
  };
}

function authHeader(config: InternalAxiosRequestConfig): string | undefined {
  const value = AxiosHeaders.from(config.headers).get('Authorization');
  return typeof value === 'string' ? value : undefined;
}

function ok(config: InternalAxiosRequestConfig, data: unknown = { ok: true }): AxiosResponse {
  return { data, status: 200, statusText: 'OK', headers: {}, config };
}

function fail(config: InternalAxiosRequestConfig, status: number): AxiosError {
  const response: AxiosResponse = { data: {}, status, statusText: '', headers: {}, config };
  return new AxiosError(`HTTP ${status}`, AxiosError.ERR_BAD_REQUEST, config, null, response);
}

// Accepts only the given bearer token; anything else is a 401.
function acceptOnly(token: string): Handler {
  return (config) => (authHeader(config) === `Bearer ${token}` ? ok(config) : fail(config, 401));
}

// Mirrors AuthContext.refresh: the real handler persists the new token before
// returning it, and the request interceptor reads it back from the store on replay.
function storing(token: string | null): Promise<string | null> {
  if (token) setAccessToken(token);
  return Promise.resolve(token);
}

// Lets pending promise callbacks and interceptors run.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('api client interceptors', () => {
  const refresh = vi.fn<() => Promise<string | null>>();
  const logout = vi.fn<() => Promise<void>>();

  beforeEach(() => {
    calls = [];
    clearTokens();
    refresh.mockReset();
    logout.mockReset().mockResolvedValue(undefined);
    registerRefreshHandler(refresh);
    registerLogoutHandler(logout);
  });

  afterEach(() => {
    api.defaults.adapter = originalAdapter;
    registerRefreshHandler(null);
    registerLogoutHandler(null);
    clearTokens();
  });

  describe('request interceptor', () => {
    it('attaches the stored access token as a bearer header', async () => {
      setAccessToken('token-a');
      useAdapter((config) => ok(config));

      await api.get('/api/users');

      expect(authHeader(calls[0])).toBe('Bearer token-a');
    });

    it('sends no Authorization header when there is no token', async () => {
      useAdapter((config) => ok(config));

      await api.get('/api/users');

      expect(authHeader(calls[0])).toBeUndefined();
    });

    it('never sends the access token to the refresh endpoint', async () => {
      setAccessToken('token-a');
      useAdapter((config) => ok(config));

      await api.post('/api/auth/refresh', { refreshToken: 'r' });

      expect(authHeader(calls[0])).toBeUndefined();
    });
  });

  describe('response interceptor', () => {
    it('passes non-401 errors through without refreshing', async () => {
      setAccessToken('token-a');
      useAdapter((config) => fail(config, 500));

      await expect(api.get('/api/users')).rejects.toMatchObject({ response: { status: 500 } });
      expect(refresh).not.toHaveBeenCalled();
      expect(logout).not.toHaveBeenCalled();
    });

    it('refreshes on 401 and replays the request with the new token', async () => {
      setAccessToken('stale');
      refresh.mockImplementation(() => storing('fresh'));
      useAdapter(acceptOnly('fresh'));

      const res = await api.get('/api/users');

      expect(res.status).toBe(200);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(2);
      expect(authHeader(calls[1])).toBe('Bearer fresh');
      expect(logout).not.toHaveBeenCalled();
    });

    it('logs out without refreshing when the refresh endpoint itself returns 401', async () => {
      useAdapter((config) => fail(config, 401));

      await expect(api.post('/api/auth/refresh', { refreshToken: 'r' })).rejects.toMatchObject({
        response: { status: 401 },
      });
      expect(refresh).not.toHaveBeenCalled();
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('logs out instead of looping when the replayed request is still 401', async () => {
      setAccessToken('stale');
      refresh.mockImplementation(() => storing('also-rejected'));
      useAdapter((config) => fail(config, 401));

      await expect(api.get('/api/users')).rejects.toMatchObject({ response: { status: 401 } });
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(2);
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('logs out and rejects with the original error when refresh returns no token', async () => {
      setAccessToken('stale');
      refresh.mockResolvedValue(null);
      useAdapter((config) => fail(config, 401));

      await expect(api.get('/api/users')).rejects.toMatchObject({ response: { status: 401 } });
      expect(calls).toHaveLength(1);
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('logs out and rejects with the refresh error when refresh throws', async () => {
      setAccessToken('stale');
      const refreshErr = new Error('refresh exploded');
      refresh.mockRejectedValue(refreshErr);
      useAdapter((config) => fail(config, 401));

      await expect(api.get('/api/users')).rejects.toBe(refreshErr);
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('refreshes once for concurrent 401s and replays every queued request', async () => {
      setAccessToken('stale');
      let resolveRefresh!: (token: string | null) => void;
      refresh.mockImplementation(
        () =>
          new Promise<string | null>((resolve) => {
            resolveRefresh = (token) => {
              if (token) setAccessToken(token);
              resolve(token);
            };
          })
      );
      useAdapter(acceptOnly('fresh'));

      const first = api.get('/api/users');
      const second = api.get('/api/roles');
      const third = api.get('/api/projects');

      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      await flush();
      resolveRefresh('fresh');

      const results = await Promise.all([first, second, third]);

      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(refresh).toHaveBeenCalledTimes(1);
      const replayed = calls.slice(3);
      expect(replayed).toHaveLength(3);
      expect(replayed.map(authHeader)).toEqual(['Bearer fresh', 'Bearer fresh', 'Bearer fresh']);
      expect(replayed.map((c) => c.url).sort()).toEqual(['/api/projects', '/api/roles', '/api/users']);
      expect(logout).not.toHaveBeenCalled();
    });

    it('rejects every queued request when a shared refresh fails', async () => {
      setAccessToken('stale');
      let resolveRefresh!: (token: string | null) => void;
      refresh.mockImplementation(
        () =>
          new Promise<string | null>((resolve) => {
            resolveRefresh = (token) => {
              if (token) setAccessToken(token);
              resolve(token);
            };
          })
      );
      useAdapter((config) => fail(config, 401));

      const first = api.get('/api/users');
      const second = api.get('/api/roles');
      const settled = Promise.allSettled([first, second]);

      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      await flush();
      resolveRefresh(null);

      const results = await settled;

      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      expect(calls).toHaveLength(2);
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('allows a fresh refresh cycle after a previous one finished', async () => {
      setAccessToken('stale');
      refresh
        .mockImplementationOnce(() => storing('fresh-1'))
        .mockImplementationOnce(() => storing('fresh-2'));

      useAdapter(acceptOnly('fresh-1'));
      await api.get('/api/users');

      setAccessToken('stale-again');
      useAdapter(acceptOnly('fresh-2'));
      await api.get('/api/users');

      expect(refresh).toHaveBeenCalledTimes(2);
      expect(logout).not.toHaveBeenCalled();
    });
  });
});
