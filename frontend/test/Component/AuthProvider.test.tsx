import { act, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthContextValue } from '../../src/auth/AuthContext';
import { useAuth } from '../../src/auth/useAuth';
import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  refreshAccessToken,
  setAccessToken,
  setRefreshToken,
} from '../../src/auth/tokenStore';

const authApi = vi.hoisted(() => ({
  login: vi.fn(),
  me: vi.fn(),
  refresh: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../../src/api/auth', () => authApi);

const ME = {
  user: { id: 'u-1', email: 'admin@example.com', name: 'Admin' },
  permissions: ['users:read', 'roles:read'],
};

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } });
}

const probe = {} as { current: AuthContextValue };

// Captures the latest context value (after commit) so tests can read state and call actions.
function Probe() {
  const value = useAuth();
  useEffect(() => {
    probe.current = value;
  });
  return null;
}

function renderProvider() {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <AuthProvider>
        <Probe />
        <Routes>
          <Route path="/login" element={<div>Login page</div>} />
          <Route path="/dashboard" element={<div>Dashboard page</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

async function renderBooted() {
  const utils = renderProvider();
  await waitFor(() => expect(probe.current.isLoading).toBe(false));
  return utils;
}

function seedTokens(access = 'access-1', refresh = 'refresh-1') {
  setAccessToken(access);
  setRefreshToken(refresh);
}

describe('AuthProvider', () => {
  beforeEach(() => {
    clearTokens();
    Object.values(authApi).forEach((fn) => fn.mockReset());
  });

  describe('boot', () => {
    it('finishes loading as signed out without calling /me when no token is stored', async () => {
      await renderBooted();

      expect(probe.current.isAuthenticated).toBe(false);
      expect(probe.current.user).toBeNull();
      expect(probe.current.permissions).toEqual([]);
      expect(authApi.me).not.toHaveBeenCalled();
    });

    it('stays loading until /me resolves, then exposes the user and permissions', async () => {
      seedTokens();
      let resolveMe!: (value: unknown) => void;
      authApi.me.mockReturnValue(new Promise((resolve) => (resolveMe = resolve)));

      renderProvider();
      expect(probe.current.isLoading).toBe(true);
      expect(probe.current.isAuthenticated).toBe(true);

      await act(async () => resolveMe(ME));

      expect(probe.current.isLoading).toBe(false);
      expect(probe.current.user).toEqual(ME.user);
      expect(probe.current.permissions).toEqual(ME.permissions);
    });

    it('clears stored tokens and signs out when /me returns 401', async () => {
      seedTokens();
      authApi.me.mockRejectedValue(httpError(401));

      await renderBooted();

      expect(probe.current.isAuthenticated).toBe(false);
      expect(probe.current.user).toBeNull();
      expect(getAccessToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();
    });

    it('keeps the tokens on a non-401 failure and retries /me after a delay', async () => {
      seedTokens();
      authApi.me.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce(ME);

      await renderBooted();

      expect(probe.current.isAuthenticated).toBe(true);
      expect(probe.current.user).toBeNull();
      expect(getAccessToken()).toBe('access-1');

      await waitFor(() => expect(probe.current.user).toEqual(ME.user), { timeout: 3000 });
      expect(probe.current.permissions).toEqual(ME.permissions);
      expect(authApi.me).toHaveBeenCalledTimes(2);
    });

    it('re-fetches the user once on window focus after a failed boot', async () => {
      seedTokens();
      authApi.me.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce(ME);

      await renderBooted();
      expect(probe.current.user).toBeNull();

      act(() => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() => expect(probe.current.user).toEqual(ME.user));
      expect(authApi.me).toHaveBeenCalledTimes(2);

      // A loaded user means later focus events do not re-fetch.
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(authApi.me).toHaveBeenCalledTimes(2);
    });
  });

  describe('login', () => {
    it('stores both tokens and loads the user on success', async () => {
      authApi.login.mockResolvedValue({ data: { accessToken: 'a-new', refreshToken: 'r-new' } });
      authApi.me.mockResolvedValue(ME);
      await renderBooted();

      let result: Awaited<ReturnType<AuthContextValue['login']>> | undefined;
      await act(async () => {
        result = await probe.current.login('admin@example.com', 'secret123');
      });

      expect(result).toEqual({ ok: true });
      expect(authApi.login).toHaveBeenCalledWith({ email: 'admin@example.com', password: 'secret123' });
      expect(getAccessToken()).toBe('a-new');
      expect(getRefreshToken()).toBe('r-new');
      expect(probe.current.isAuthenticated).toBe(true);
      expect(probe.current.user).toEqual(ME.user);
      expect(probe.current.permissions).toEqual(ME.permissions);
    });

    it('still succeeds with an empty profile when /me fails after login', async () => {
      authApi.login.mockResolvedValue({ accessToken: 'a-new', refreshToken: 'r-new' });
      authApi.me.mockRejectedValue(httpError(500));
      await renderBooted();

      let result: Awaited<ReturnType<AuthContextValue['login']>> | undefined;
      await act(async () => {
        result = await probe.current.login('admin@example.com', 'secret123');
      });

      expect(result).toEqual({ ok: true });
      expect(probe.current.isAuthenticated).toBe(true);
      expect(probe.current.user).toBeNull();
      expect(probe.current.permissions).toEqual([]);
    });

    it('fails without storing anything when the response lacks a refresh token', async () => {
      authApi.login.mockResolvedValue({ accessToken: 'a-new' });
      await renderBooted();

      let result: Awaited<ReturnType<AuthContextValue['login']>> | undefined;
      await act(async () => {
        result = await probe.current.login('admin@example.com', 'secret123');
      });

      expect(result).toMatchObject({ ok: false });
      expect(getAccessToken()).toBeNull();
      expect(probe.current.isAuthenticated).toBe(false);
      expect(authApi.me).not.toHaveBeenCalled();
    });

    it('returns the server error message when login is rejected', async () => {
      authApi.login.mockRejectedValue({
        response: { status: 401, data: { ok: false, error: { code: 'X', message: 'Invalid credentials' } } },
      });
      await renderBooted();

      let result: Awaited<ReturnType<AuthContextValue['login']>> | undefined;
      await act(async () => {
        result = await probe.current.login('admin@example.com', 'wrong');
      });

      expect(result).toEqual({ ok: false, error: 'Invalid credentials' });
      expect(probe.current.isAuthenticated).toBe(false);
    });
  });

  describe('logout', () => {
    it('revokes the refresh token, clears state and navigates to /login', async () => {
      seedTokens();
      authApi.me.mockResolvedValue(ME);
      authApi.logout.mockResolvedValue({});
      await renderBooted();
      expect(screen.getByText('Dashboard page')).toBeTruthy();

      await act(async () => {
        await probe.current.logout();
      });

      expect(authApi.logout).toHaveBeenCalledWith({ refreshToken: 'refresh-1' });
      expect(getAccessToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();
      expect(probe.current.isAuthenticated).toBe(false);
      expect(probe.current.user).toBeNull();
      expect(probe.current.permissions).toEqual([]);
      expect(screen.getByText('Login page')).toBeTruthy();
    });

    it('still clears local state when the logout request fails', async () => {
      seedTokens();
      authApi.me.mockResolvedValue(ME);
      authApi.logout.mockRejectedValue(httpError(500));
      await renderBooted();

      await act(async () => {
        await probe.current.logout();
      });

      expect(getAccessToken()).toBeNull();
      expect(probe.current.isAuthenticated).toBe(false);
      expect(screen.getByText('Login page')).toBeTruthy();
    });
  });

  describe('refresh', () => {
    it('returns null without calling the API when no refresh token is stored', async () => {
      await renderBooted();

      let token: string | null = 'unset';
      await act(async () => {
        token = await probe.current.refresh();
      });

      expect(token).toBeNull();
      expect(authApi.refresh).not.toHaveBeenCalled();
    });

    it('rotates both tokens and updates the context on success', async () => {
      seedTokens();
      authApi.me.mockResolvedValue(ME);
      authApi.refresh.mockResolvedValue({ accessToken: 'access-2', refreshToken: 'refresh-2' });
      await renderBooted();

      let token: string | null = null;
      await act(async () => {
        token = await probe.current.refresh();
      });

      expect(token).toBe('access-2');
      expect(authApi.refresh).toHaveBeenCalledWith({ refreshToken: 'refresh-1' });
      expect(getAccessToken()).toBe('access-2');
      expect(getRefreshToken()).toBe('refresh-2');
      expect(probe.current.accessToken).toBe('access-2');
    });

    it('returns null and keeps the old tokens when the response is incomplete', async () => {
      seedTokens();
      authApi.me.mockResolvedValue(ME);
      authApi.refresh.mockResolvedValue({ accessToken: 'access-2' });
      await renderBooted();

      let token: string | null = 'unset';
      await act(async () => {
        token = await probe.current.refresh();
      });

      expect(token).toBeNull();
      expect(getAccessToken()).toBe('access-1');
      expect(getRefreshToken()).toBe('refresh-1');
    });

    it('returns null when the refresh request throws', async () => {
      seedTokens();
      authApi.me.mockResolvedValue(ME);
      authApi.refresh.mockRejectedValue(httpError(401));
      await renderBooted();

      let token: string | null = 'unset';
      await act(async () => {
        token = await probe.current.refresh();
      });

      expect(token).toBeNull();
    });
  });

  it('wires its refresh handler into the token store and unregisters it on unmount', async () => {
    seedTokens();
    authApi.me.mockResolvedValue(ME);
    authApi.refresh.mockResolvedValue({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    const { unmount } = await renderBooted();

    let token: string | null = null;
    await act(async () => {
      token = await refreshAccessToken();
    });
    expect(token).toBe('access-2');

    unmount();
    authApi.refresh.mockClear();

    await expect(refreshAccessToken()).resolves.toBeNull();
    expect(authApi.refresh).not.toHaveBeenCalled();
  });
});
