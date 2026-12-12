import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../src/api/users';
import { useEditUserForm } from '../../src/pages/Users/useEditUserForm';

const api = vi.hoisted(() => ({
  updateUser: vi.fn(),
  getRoles: vi.fn(),
}));

vi.mock('../../src/api/users', () => ({ updateUser: api.updateUser }));
vi.mock('../../src/api/roles', () => ({ getRoles: api.getRoles }));

const USER: User = {
  id: 'u-1',
  name: 'Jane Doe',
  email: 'jane@example.com',
  status: 'ACTIVE',
  roleId: 'r-viewer',
};

const ROLES = [
  { id: 'r-admin', name: 'Admin' },
  { id: 'r-viewer', name: 'Viewer' },
];

type Props = Parameters<typeof useEditUserForm>[0];
type Result = { current: ReturnType<typeof useEditUserForm> };

function setup(overrides: Partial<Props> = {}) {
  const props: Props = {
    isOpen: true,
    user: USER,
    canEdit: true,
    onUpdated: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    ...overrides,
  };
  const hook = renderHook((p: Props) => useEditUserForm(p), { initialProps: props });
  return { ...hook, props };
}

async function submit(result: Result) {
  await act(async () => {
    await result.current.onSubmit();
  });
}

describe('useEditUserForm', () => {
  beforeEach(() => {
    api.updateUser.mockReset().mockResolvedValue(USER);
    api.getRoles
      .mockReset()
      .mockResolvedValue({ data: ROLES, meta: { page: 1, limit: 100, total: 2, hasNext: false } });
  });

  it('pre-fills the form from the user when opened', () => {
    const { result } = setup();

    expect(result.current).toMatchObject({
      name: 'Jane Doe',
      email: 'jane@example.com',
      status: 'ACTIVE',
      roleId: 'r-viewer',
      password: '',
      fieldError: null,
      conflictError: null,
    });
  });

  it('uses an empty roleId when the user has none', () => {
    const { result } = setup({ user: { ...USER, roleId: undefined } });
    expect(result.current.roleId).toBe('');
  });

  it('re-fills from a different user and discards unsaved edits', () => {
    const { result, rerender, props } = setup();
    act(() => result.current.setName('Unsaved'));

    rerender({ ...props, user: { ...USER, id: 'u-2', name: 'John Roe', email: 'john@example.com' } });

    expect(result.current.name).toBe('John Roe');
    expect(result.current.email).toBe('john@example.com');
  });

  it('loads roles only when open, editable and a user is selected', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.roles).toEqual(ROLES));
    expect(api.getRoles).toHaveBeenCalledTimes(1);

    api.getRoles.mockClear();
    setup({ isOpen: false });
    setup({ canEdit: false });
    setup({ user: null });
    expect(api.getRoles).not.toHaveBeenCalled();
  });

  it('exposes a roles error when loading fails', async () => {
    api.getRoles.mockRejectedValue(new Error('roles down'));
    const { result } = setup();

    await waitFor(() => expect(result.current.rolesError).toBe('roles down'));
    expect(result.current.roles).toEqual([]);
  });

  describe('validation', () => {
    it('requires name and email', async () => {
      const { result } = setup();
      act(() => result.current.setName('  '));

      await submit(result);

      expect(result.current.fieldError).toBe('Name and email are required.');
      expect(api.updateUser).not.toHaveBeenCalled();
    });

    it('rejects an email without "@"', async () => {
      const { result } = setup();
      act(() => result.current.setEmail('jane.example.com'));

      await submit(result);

      expect(result.current.fieldError).toBe('Please enter a valid email address.');
    });

    it('rejects a new password shorter than 8 characters', async () => {
      const { result } = setup();
      act(() => result.current.setPassword('short'));

      await submit(result);

      expect(result.current.fieldError).toBe('Password must be at least 8 characters.');
      expect(api.updateUser).not.toHaveBeenCalled();
    });
  });

  describe('submit', () => {
    it('sends only name, email and status when role and password are unchanged', async () => {
      const { result, props } = setup();
      act(() => {
        result.current.setName('  Jane Q. Doe ');
        result.current.setStatus('INACTIVE');
      });

      await submit(result);

      expect(api.updateUser).toHaveBeenCalledWith('u-1', {
        name: 'Jane Q. Doe',
        email: 'jane@example.com',
        status: 'INACTIVE',
      });
      expect(props.onUpdated).toHaveBeenCalledTimes(1);
    });

    it('sends roleId only when it differs from the original role', async () => {
      const { result } = setup();
      act(() => result.current.setRoleId('r-admin'));

      await submit(result);

      expect(api.updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({ roleId: 'r-admin' }));
    });

    it('sends a new password when one is entered', async () => {
      const { result } = setup();
      act(() => result.current.setPassword('newpassword'));

      await submit(result);

      expect(api.updateUser).toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({ password: 'newpassword' })
      );
    });

    it('treats a whitespace-only password as "no change"', async () => {
      const { result } = setup();
      act(() => result.current.setPassword('   '));

      await submit(result);

      expect(api.updateUser.mock.calls[0][1]).not.toHaveProperty('password');
    });

    it('shows an inline conflict error on 409 without calling onError', async () => {
      api.updateUser.mockRejectedValue({ response: { status: 409 } });
      const { result, props } = setup();

      await submit(result);

      expect(result.current.conflictError).toBe('Email already exists.');
      expect(props.onError).not.toHaveBeenCalled();
      expect(props.onUpdated).not.toHaveBeenCalled();
      expect(result.current.submitting).toBe(false);
    });

    it('shows other failures (e.g. last-admin lockout) in the form and reports them through onError', async () => {
      api.updateUser.mockRejectedValue(new Error('Cannot remove the last admin.'));
      const { result, props } = setup();

      await submit(result);

      expect(props.onError).toHaveBeenCalledWith('Cannot remove the last admin.');
      expect(result.current.submitError).toBe('Cannot remove the last admin.');
    });

    it('does nothing without edit permission or a user', async () => {
      const noPerm = setup({ canEdit: false });
      await submit(noPerm.result);
      const noUser = setup({ user: null });
      await submit(noUser.result);

      expect(api.updateUser).not.toHaveBeenCalled();
    });
  });
});
