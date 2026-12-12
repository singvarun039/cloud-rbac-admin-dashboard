import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../src/api/users';
import { useUserActions } from '../../src/pages/Users/useUserActions';

const mocks = vi.hoisted(() => ({
  deleteUser: vi.fn(),
  permanentlyDeleteUser: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/api/users', () => ({
  deleteUser: mocks.deleteUser,
  permanentlyDeleteUser: mocks.permanentlyDeleteUser,
}));

vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const ALICE: User = { id: 'u-1', name: 'Alice', email: 'alice@example.com', status: 'ACTIVE' };
const BOB: User = { id: 'u-2', name: 'Bob', email: 'bob@example.com', status: 'ACTIVE' };

type Props = Parameters<typeof useUserActions>[0];

function setup(overrides: Partial<Props> = {}) {
  const props: Props = {
    canWriteUsers: true,
    users: [ALICE, BOB],
    page: 1,
    setPage: vi.fn(),
    fetchUsers: vi.fn().mockResolvedValue(undefined),
    setError: vi.fn(),
    setSuccess: vi.fn(),
    ...overrides,
  };
  return { ...renderHook(() => useUserActions(props)), props };
}

// Applies a functional setPage update to a starting page.
function applyPageUpdate(setPage: Props['setPage'], from: number): number {
  const arg = vi.mocked(setPage).mock.calls[0][0];
  return typeof arg === 'function' ? arg(from) : arg;
}

describe('useUserActions', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset());
    mocks.deleteUser.mockResolvedValue(undefined);
    mocks.permanentlyDeleteUser.mockResolvedValue(undefined);
  });

  describe('deactivate', () => {
    async function confirmDeactivate(result: { current: ReturnType<typeof useUserActions> }, u: User) {
      act(() => {
        result.current.setDeactivateTarget(u);
        result.current.setDeactivateOpen(true);
      });
      await act(async () => {
        result.current.onConfirmDeactivate();
      });
    }

    it('closes the dialog, deactivates the user and refetches the current page', async () => {
      const { result, props } = setup();

      await confirmDeactivate(result, ALICE);

      expect(result.current.deactivateOpen).toBe(false);
      expect(mocks.deleteUser).toHaveBeenCalledWith('u-1');
      expect(props.fetchUsers).toHaveBeenCalledTimes(1);
      expect(props.setPage).not.toHaveBeenCalled();
      expect(props.setSuccess).toHaveBeenLastCalledWith('User deactivated.');
      expect(mocks.toastSuccess).toHaveBeenCalledWith('User deactivated');
    });

    it('steps back a page instead of refetching when the last row on a later page is removed', async () => {
      const { result, props } = setup({ users: [ALICE], page: 3 });

      await confirmDeactivate(result, ALICE);

      expect(props.fetchUsers).not.toHaveBeenCalled();
      expect(applyPageUpdate(props.setPage, 3)).toBe(2);
    });

    it('refetches page 1 rather than going to page 0 when its last row is removed', async () => {
      const { result, props } = setup({ users: [ALICE], page: 1 });

      await confirmDeactivate(result, ALICE);

      expect(props.setPage).not.toHaveBeenCalled();
      expect(props.fetchUsers).toHaveBeenCalledTimes(1);
    });

    it('surfaces the server error (e.g. self-deactivation) and does not refetch', async () => {
      mocks.deleteUser.mockRejectedValue(new Error('You cannot deactivate your own account.'));
      const { result, props } = setup();

      await confirmDeactivate(result, ALICE);

      expect(props.setError).toHaveBeenCalledWith('You cannot deactivate your own account.');
      expect(mocks.toastError).toHaveBeenCalledWith('Action failed', {
        description: 'You cannot deactivate your own account.',
      });
      expect(props.fetchUsers).not.toHaveBeenCalled();
      expect(props.setSuccess).not.toHaveBeenCalledWith('User deactivated.');
    });

    it('does nothing without a target', async () => {
      const { result } = setup();

      await act(async () => {
        result.current.onConfirmDeactivate();
      });

      expect(mocks.deleteUser).not.toHaveBeenCalled();
    });

    it('does not call the API without write permission', async () => {
      const { result } = setup({ canWriteUsers: false });

      await confirmDeactivate(result, ALICE);

      expect(mocks.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe('permanent delete', () => {
    function arm(result: { current: ReturnType<typeof useUserActions> }, confirmText: string) {
      act(() => {
        result.current.setDeleteTarget(BOB);
        result.current.setDeleteOpen(true);
        result.current.setDeleteConfirmText(confirmText);
      });
    }

    async function confirm(result: { current: ReturnType<typeof useUserActions> }) {
      await act(async () => {
        await result.current.onConfirmDelete();
      });
    }

    it('blocks the delete when the typed confirmation does not match the email', async () => {
      const { result, props } = setup();
      arm(result, 'bob@example');

      await confirm(result);

      expect(mocks.permanentlyDeleteUser).not.toHaveBeenCalled();
      expect(props.setError).toHaveBeenCalledWith('Type bob@example.com to confirm deletion.');
      expect(mocks.toastError).toHaveBeenCalledWith('Delete blocked', expect.anything());
      expect(result.current.deleteOpen).toBe(true);
    });

    it('accepts the confirmation with surrounding whitespace, deletes and resets to page 1', async () => {
      const { result, props } = setup({ page: 4 });
      arm(result, '  bob@example.com ');

      await confirm(result);

      expect(mocks.permanentlyDeleteUser).toHaveBeenCalledWith('u-2');
      expect(result.current.deleteOpen).toBe(false);
      expect(result.current.deleteTarget).toBeNull();
      expect(result.current.deleteConfirmText).toBe('');
      expect(props.setPage).toHaveBeenCalledWith(1);
      expect(props.fetchUsers).toHaveBeenCalledWith({ page: 1 });
      expect(props.setSuccess).toHaveBeenCalledWith('User deleted permanently.');
    });

    it('keeps the dialog open and reports the error when the delete fails', async () => {
      mocks.permanentlyDeleteUser.mockRejectedValue(new Error('Cannot delete the last admin.'));
      const { result, props } = setup();
      arm(result, 'bob@example.com');

      await confirm(result);

      expect(props.setError).toHaveBeenCalledWith('Cannot delete the last admin.');
      expect(result.current.deleteOpen).toBe(true);
      expect(result.current.deleteTarget).toEqual(BOB);
      expect(props.fetchUsers).not.toHaveBeenCalled();
    });

    it('does nothing without write permission', async () => {
      const { result } = setup({ canWriteUsers: false });
      arm(result, 'bob@example.com');

      await confirm(result);

      expect(mocks.permanentlyDeleteUser).not.toHaveBeenCalled();
    });
  });
});
