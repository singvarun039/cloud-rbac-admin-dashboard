import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProtectedRoute from '../../src/components/ProtectedRoute';
import RequirePermissionRoute from '../../src/components/RequirePermissionRoute';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({
  useAuth: () => mocks.useAuth(),
}));

type AuthState = {
  isAuthenticated?: boolean;
  isLoading?: boolean;
  permissions?: string[];
};

function setAuth(state: AuthState) {
  mocks.useAuth.mockReturnValue({
    isAuthenticated: false,
    isLoading: false,
    permissions: [],
    ...state,
  });
}

// Exposes the router state the guard redirected with.
function LoginProbe() {
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '';
  return <div data-testid="login-page">from:{from}</div>;
}

function renderProtected(initialPath = '/users') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/login" element={<LoginProbe />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/users" element={<div>Users content</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function renderPermissionGuarded() {
  return render(
    <MemoryRouter initialEntries={['/roles']}>
      <Routes>
        <Route
          element={
            <RequirePermissionRoute
              permission="roles:read"
              pageTitle="Roles"
              description="You need roles:read to view roles."
            />
          }
        >
          <Route path="/roles" element={<div>Roles content</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

describe('ProtectedRoute', () => {
  beforeEach(() => {
    mocks.useAuth.mockReset();
  });

  it('shows a loading skeleton and neither redirects nor renders while auth is loading', () => {
    setAuth({ isLoading: true, isAuthenticated: false });

    const { container } = renderProtected();

    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    expect(screen.queryByTestId('login-page')).toBeNull();
    expect(screen.queryByText('Users content')).toBeNull();
  });

  it('redirects unauthenticated users to /login, remembering where they came from', () => {
    setAuth({ isAuthenticated: false });

    renderProtected('/users');

    expect(screen.getByTestId('login-page').textContent).toBe('from:/users');
    expect(screen.queryByText('Users content')).toBeNull();
  });

  it('renders the nested route for authenticated users', () => {
    setAuth({ isAuthenticated: true });

    renderProtected();

    expect(screen.getByText('Users content')).toBeTruthy();
    expect(screen.queryByTestId('login-page')).toBeNull();
  });
});

describe('RequirePermissionRoute', () => {
  beforeEach(() => {
    mocks.useAuth.mockReset();
  });

  it('shows a loading skeleton instead of a premature Forbidden while auth is loading', () => {
    setAuth({ isLoading: true, permissions: [] });

    const { container } = renderPermissionGuarded();

    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    expect(screen.queryByText('Forbidden (403)')).toBeNull();
    expect(screen.queryByText('Roles content')).toBeNull();
  });

  it('renders Forbidden with the page title and description when the permission is missing', () => {
    setAuth({ isAuthenticated: true, permissions: ['users:read'] });

    renderPermissionGuarded();

    expect(screen.getByRole('heading', { name: 'Roles' })).toBeTruthy();
    expect(screen.getByText('Forbidden (403)')).toBeTruthy();
    expect(screen.getByText('You need roles:read to view roles.')).toBeTruthy();
    expect(screen.queryByText('Roles content')).toBeNull();
  });

  it('requires an exact permission match', () => {
    setAuth({ isAuthenticated: true, permissions: ['roles:read:all', 'roles'] });

    renderPermissionGuarded();

    expect(screen.getByText('Forbidden (403)')).toBeTruthy();
  });

  it('renders the nested route when the user has the permission', () => {
    setAuth({ isAuthenticated: true, permissions: ['users:read', 'roles:read'] });

    renderPermissionGuarded();

    expect(screen.getByText('Roles content')).toBeTruthy();
    expect(screen.queryByText('Forbidden (403)')).toBeNull();
  });
});
