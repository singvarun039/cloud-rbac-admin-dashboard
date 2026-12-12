import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Layout from '../../src/components/Layout';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));

const ALL_PERMISSIONS = ['users.read', 'roles.read', 'projects.read', 'audit.read'];

function setAuth(permissions: string[], user: { name?: string; email?: string } | null = {
  name: 'Ada Admin',
  email: 'ada@example.com',
}) {
  mocks.useAuth.mockReturnValue({ permissions, user, logout: mocks.logout });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="*" element={<div>Page body</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function navLabels() {
  const nav = screen.getByRole('navigation', { name: 'Primary' });
  return within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent?.trim());
}

async function openUserMenu() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'User menu' }));
  });
}

describe('Layout', () => {
  beforeEach(() => {
    mocks.logout.mockReset().mockResolvedValue(undefined);
    setAuth(ALL_PERMISSIONS);
  });

  it('renders the routed page inside the shell', () => {
    renderAt('/');
    expect(screen.getByText('Page body')).toBeTruthy();
  });

  describe('navigation', () => {
    it('shows every section to a user with all read permissions', () => {
      renderAt('/');
      expect(navLabels()).toEqual(['Dashboard', 'Users', 'Roles', 'Projects', 'Audit Logs']);
    });

    it('shows only the dashboard without any read permissions', () => {
      setAuth([]);
      renderAt('/');
      expect(navLabels()).toEqual(['Dashboard']);
    });

    it.each([
      ['users.read', 'Users'],
      ['roles.read', 'Roles'],
      ['projects.read', 'Projects'],
      ['audit.read', 'Audit Logs'],
    ])('gates the section behind %s', (permission, label) => {
      setAuth(ALL_PERMISSIONS.filter((p) => p !== permission));
      renderAt('/');

      expect(navLabels()).not.toContain(label);
      expect(navLabels()).toHaveLength(4);
    });

    it('marks the current section as active', () => {
      renderAt('/roles');

      const nav = screen.getByRole('navigation', { name: 'Primary' });
      expect(within(nav).getByRole('link', { name: 'Roles' }).getAttribute('aria-current')).toBe('page');
      expect(within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull();
    });
  });

  describe('page title', () => {
    it.each([
      ['/', 'Dashboard'],
      ['/users', 'Users'],
      ['/audit-logs/', 'Audit Logs'],
    ])('shows the title for %s', (path, title) => {
      renderAt(path);
      const header = document.querySelector('header') as HTMLElement;
      expect(within(header).getByText(title)).toBeTruthy();
    });

    it('shows no title for an unknown route', () => {
      renderAt('/somewhere-else');
      const header = document.querySelector('header') as HTMLElement;
      expect(within(header).queryByText(/dashboard|users|roles|projects|audit logs/i)).toBeNull();
    });
  });

  describe('user menu', () => {
    it('shows the signed-in user’s name and email', async () => {
      renderAt('/');
      await openUserMenu();

      expect(screen.getByText('Ada Admin')).toBeTruthy();
      expect(screen.getByText('ada@example.com')).toBeTruthy();
    });

    it('falls back to placeholders when the profile is unavailable', async () => {
      setAuth(ALL_PERMISSIONS, null);
      renderAt('/');
      await openUserMenu();

      expect(screen.getByText('Signed in')).toBeTruthy();
      expect(screen.getByText('—')).toBeTruthy();
    });

    it('logs out, closing the menu and disabling the trigger until logout finishes', async () => {
      let finishLogout!: () => void;
      mocks.logout.mockReturnValue(new Promise<void>((r) => (finishLogout = r)));
      renderAt('/');
      await openUserMenu();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
      });

      expect(mocks.logout).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'Logout' })).toBeNull();
      const trigger = screen.getByRole('button', { name: 'User menu' }) as HTMLButtonElement;
      expect(trigger.disabled).toBe(true);

      await act(async () => finishLogout());
      expect(trigger.disabled).toBe(false);
    });
  });
});
