import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Role } from '../../src/api/roles';
import type { User } from '../../src/api/users';
import { RolesTable } from '../../src/pages/Roles/RolesTable';
import { UsersTable } from '../../src/pages/Users/UsersTable';

// Opens the row's Radix dropdown via keyboard (pointer events are unreliable in jsdom).
async function openRowMenu(rowText: string) {
  const row = screen.getByText(rowText).closest('tr') as HTMLElement;
  const trigger = within(row).getByRole('button', { name: /action/i });
  await act(async () => {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
  });
  return screen.getByRole('menu');
}

function menuItemLabels(menu: HTMLElement) {
  return within(menu)
    .getAllByRole('menuitem')
    .map((el) => el.textContent?.trim());
}

function isDisabled(item: HTMLElement) {
  return item.hasAttribute('data-disabled') || item.getAttribute('aria-disabled') === 'true';
}

async function select(menu: HTMLElement, label: string | RegExp) {
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: label }));
  });
}

const ALICE: User = {
  id: 'u-1',
  name: 'Alice',
  email: 'alice@example.com',
  status: 'ACTIVE',
  createdAt: '2026-01-02T00:00:00Z',
};
const BOB: User = { id: 'u-2', name: 'Bob', email: 'bob@example.com', status: 'INACTIVE' };

describe('UsersTable', () => {
  type Props = Parameters<typeof UsersTable>[0];

  function renderUsers(overrides: Partial<Props> = {}) {
    const props: Props = {
      users: [ALICE, BOB],
      loading: false,
      canReadUsers: true,
      canWriteUsers: true,
      canEditUsers: true,
      meId: 'u-1',
      roleTextForUser: (u) => (u.id === 'u-1' ? { text: 'Admin +1', title: 'Admin, Editor' } : { text: '—' }),
      onRequestView: vi.fn(),
      onOpenEdit: vi.fn(),
      onRequestDeactivate: vi.fn(),
      onRequestDelete: vi.fn(),
      ...overrides,
    };
    return { ...render(<UsersTable {...props} />), props };
  }

  it('renders skeleton rows instead of data while loading', () => {
    const { container } = renderUsers({ loading: true });

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    expect(screen.queryByText('Alice')).toBeNull();
  });

  it('shows an empty state when there are no users', () => {
    renderUsers({ users: [] });
    expect(screen.getByText('No users found.')).toBeTruthy();
  });

  it('renders each user with role text (and full list as a tooltip) and status', () => {
    renderUsers();

    const row = screen.getByText('Alice').closest('tr') as HTMLElement;
    expect(within(row).getByText('alice@example.com')).toBeTruthy();
    expect(within(row).getByText('Admin +1').getAttribute('title')).toBe('Admin, Editor');
    expect(within(row).getByText('ACTIVE')).toBeTruthy();
    expect(within(screen.getByText('Bob').closest('tr') as HTMLElement).getByText('INACTIVE')).toBeTruthy();
  });

  it('shows no action menu without users.read', () => {
    renderUsers({ canReadUsers: false });
    expect(screen.queryByRole('button', { name: /action/i })).toBeNull();
  });

  it('offers only View to read-only users', async () => {
    renderUsers({ canEditUsers: false, canWriteUsers: false });

    const menu = await openRowMenu('Bob');

    expect(menuItemLabels(menu)).toEqual(['View']);
  });

  it('adds Edit for users.edit, but not the destructive actions', async () => {
    renderUsers({ canEditUsers: true, canWriteUsers: false });

    const menu = await openRowMenu('Bob');

    expect(menuItemLabels(menu)).toEqual(['View', 'Edit']);
  });

  it('offers every action to users.write and calls back with the row', async () => {
    const { props } = renderUsers();

    let menu = await openRowMenu('Bob');
    expect(menuItemLabels(menu)).toEqual(['View', 'Edit', 'Deactivate', 'Delete']);
    await select(menu, /view/i);
    expect(props.onRequestView).toHaveBeenCalledWith(BOB);

    menu = await openRowMenu('Bob');
    await select(menu, /edit/i);
    expect(props.onOpenEdit).toHaveBeenCalledWith(BOB);

    menu = await openRowMenu('Bob');
    await select(menu, /deactivate/i);
    expect(props.onRequestDeactivate).toHaveBeenCalledWith(BOB);

    menu = await openRowMenu('Bob');
    await select(menu, /delete/i);
    expect(props.onRequestDelete).toHaveBeenCalledWith(BOB);
  });

  it('disables Delete on the signed-in user’s own row', async () => {
    const { props } = renderUsers({ meId: 'u-1' });

    const menu = await openRowMenu('Alice');
    const del = within(menu).getByRole('menuitem', { name: /delete/i });
    expect(isDisabled(del)).toBe(true);

    await act(async () => {
      fireEvent.click(del);
    });
    expect(props.onRequestDelete).not.toHaveBeenCalled();
  });

  it('keeps Delete enabled on other rows and when the current user is unknown', async () => {
    renderUsers({ meId: undefined });

    const menu = await openRowMenu('Alice');

    expect(isDisabled(within(menu).getByRole('menuitem', { name: /delete/i }))).toBe(false);
  });
});

describe('RolesTable', () => {
  type Props = Parameters<typeof RolesTable>[0];

  const AUDITOR: Role = {
    id: 'r-1',
    name: 'Auditor',
    description: 'Reads audit logs',
    permissions: [
      { id: 'p-1', key: 'audit.read' },
      { id: 'p-2', key: 'users.read' },
    ] as unknown as Role['permissions'],
    permissionCount: 99,
  };
  const SUPPORT: Role = { id: 'r-2', name: 'Support', description: null, permissionCount: 5 };
  const EMPTY: Role = { id: 'r-3', name: 'Empty', description: null };
  const ADMIN: Role = { id: 'r-4', name: 'ADMIN', description: 'System administrator' };

  function renderRoles(overrides: Partial<Props> = {}) {
    const props: Props = {
      roles: [AUDITOR, SUPPORT, EMPTY, ADMIN],
      loading: false,
      canReadRoles: true,
      canWriteRoles: true,
      canEditRoles: true,
      canReadPermissions: true,
      onRequestView: vi.fn(),
      onOpenEdit: vi.fn(),
      onRequestAssign: vi.fn(),
      onRequestDelete: vi.fn(),
      ...overrides,
    };
    return { ...render(<RolesTable {...props} />), props };
  }

  const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

  it('renders skeleton rows while loading and an empty state when there are no roles', () => {
    const { container, unmount } = renderRoles({ loading: true });
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    unmount();

    renderRoles({ roles: [] });
    expect(screen.getByText('No roles found.')).toBeTruthy();
  });

  it('counts permissions from the array first, then permissionCount, then zero', () => {
    renderRoles();

    expect(within(rowOf('Auditor')).getByText('2 permissions')).toBeTruthy();
    expect(within(rowOf('Support')).getByText('5 permissions')).toBeTruthy();
    expect(within(rowOf('Empty')).getByText('0 permissions')).toBeTruthy();
  });

  it('shows a dash for a missing description', () => {
    renderRoles();
    expect(within(rowOf('Support')).getByText('-')).toBeTruthy();
  });

  it('offers only View to read-only users', async () => {
    renderRoles({ canEditRoles: false, canWriteRoles: false });

    expect(menuItemLabels(await openRowMenu('Auditor'))).toEqual(['View']);
  });

  it('adds Edit and Assign Permissions for roles.edit, without Delete', async () => {
    const { props } = renderRoles({ canWriteRoles: false });

    let menu = await openRowMenu('Auditor');
    expect(menuItemLabels(menu)).toEqual(['View', 'Edit', 'Assign Permissions']);
    await select(menu, /assign permissions/i);
    expect(props.onRequestAssign).toHaveBeenCalledWith(AUDITOR);

    menu = await openRowMenu('Auditor');
    await select(menu, /edit/i);
    expect(props.onOpenEdit).toHaveBeenCalledWith(AUDITOR);
  });

  it('disables Assign Permissions without permissions.read', async () => {
    renderRoles({ canReadPermissions: false });

    const menu = await openRowMenu('Auditor');

    expect(isDisabled(within(menu).getByRole('menuitem', { name: /assign permissions/i }))).toBe(true);
  });

  it('allows deleting a custom role', async () => {
    const { props } = renderRoles();

    const menu = await openRowMenu('Auditor');
    await select(menu, 'Delete');

    expect(props.onRequestDelete).toHaveBeenCalledWith(AUDITOR);
  });

  it.each(['ADMIN', 'EDITOR', 'USER', 'VIEWER'])(
    'protects the %s system role from deletion',
    async (name) => {
      const { props } = renderRoles({ roles: [{ id: `sys-${name}`, name, description: null }] });

      const menu = await openRowMenu(name);
      const del = within(menu).getByRole('menuitem', { name: /delete \(system role\)/i });

      expect(isDisabled(del)).toBe(true);
      await act(async () => {
        fireEvent.click(del);
      });
      expect(props.onRequestDelete).not.toHaveBeenCalled();
    }
  );
});
