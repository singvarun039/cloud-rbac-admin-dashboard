import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCreateUserForm } from '../../src/pages/Users/useCreateUserForm';

const api = vi.hoisted(() => ({
  createUser: vi.fn(),
  getRoles: vi.fn(),
}));

vi.mock('../../src/api/users', () => ({ createUser: api.createUser }));
vi.mock('../../src/api/roles', () => ({ getRoles: api.getRoles }));

const ROLES = [
  { id: 'r-admin', name: 'Admin' },
  { id: 'r-viewer', name: ' Viewer ' },
  { id: 'r-user', name: 'User' },
];

function rolesResponse(data: unknown[]) {
  return { data, meta: { page: 1, limit: 100, total: data.length, hasNext: false } };
}

function setup(overrides: Partial<Parameters<typeof useCreateUserForm>[0]> = {}) {
  const props = {
    isOpen: true,
    canWrite: true,
    onCreated: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    ...overrides,
  };
  const hook = renderHook((p: typeof props) => useCreateUserForm(p), { initialProps: props });
  return { ...hook, props };
}

// Fills every field with valid values.
function fillValid(result: { current: ReturnType<typeof useCreateUserForm> }) {
  act(() => {
    result.current.setName('  Jane Doe  ');
    result.current.setEmail('  jane@example.com ');
    result.current.setPassword('password1');
  });
}

async function submit(result: { current: ReturnType<typeof useCreateUserForm> }) {
  await act(async () => {
    await result.current.onSubmit();
  });
}

describe('useCreateUserForm', () => {
  beforeEach(() => {
    api.createUser.mockReset().mockResolvedValue({ id: 'u-new' });
    api.getRoles.mockReset().mockResolvedValue(rolesResponse(ROLES));
  });

  describe('roles loading', () => {
    it('loads roles when opened and prefers "viewer" as the system default', async () => {
      const { result } = setup();

      await waitFor(() => expect(result.current.rolesLoading).toBe(false));

      expect(api.getRoles).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        { signal: expect.any(AbortSignal) }
      );
      expect(result.current.roles).toEqual(ROLES);
      expect(result.current.systemDefaultRoleName).toBe(' Viewer ');
    });

    it('falls back to "user" and then to the first role for the system default', async () => {
      api.getRoles.mockResolvedValue(rolesResponse([ROLES[0], ROLES[2]]));
      const first = setup();
      await waitFor(() => expect(first.result.current.systemDefaultRoleName).toBe('User'));
      first.unmount();

      api.getRoles.mockResolvedValue(rolesResponse([ROLES[0]]));
      const second = setup();
      await waitFor(() => expect(second.result.current.systemDefaultRoleName).toBe('Admin'));
    });

    it('does not load roles when closed or without write permission', () => {
      setup({ isOpen: false });
      setup({ canWrite: false });
      expect(api.getRoles).not.toHaveBeenCalled();
    });

    it('exposes a roles error when loading fails', async () => {
      api.getRoles.mockRejectedValue(new Error('roles down'));
      const { result } = setup();

      await waitFor(() => expect(result.current.rolesError).toBe('roles down'));
      expect(result.current.roles).toEqual([]);
      expect(result.current.systemDefaultRoleName).toBeNull();
    });

    it('ignores cancellation errors and aborts the request when closed', async () => {
      let signal: AbortSignal | undefined;
      api.getRoles.mockImplementation((_params, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return Promise.reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
      });
      const { result, rerender, props } = setup();

      await waitFor(() => expect(result.current.rolesLoading).toBe(false));
      expect(result.current.rolesError).toBeNull();

      rerender({ ...props, isOpen: false });
      expect(signal?.aborted).toBe(true);
    });
  });

  describe('validation', () => {
    it.each([
      ['name', { name: '   ', email: 'a@b.c', password: 'password1' }],
      ['email', { name: 'A', email: '', password: 'password1' }],
      ['password', { name: 'A', email: 'a@b.c', password: '' }],
    ])('requires %s', async (_field, values) => {
      const { result } = setup();
      act(() => {
        result.current.setName(values.name);
        result.current.setEmail(values.email);
        result.current.setPassword(values.password);
      });

      await submit(result);

      expect(result.current.fieldError).toBe('Name, email, and password are required.');
      expect(api.createUser).not.toHaveBeenCalled();
    });

    it('rejects an email without "@"', async () => {
      const { result } = setup();
      fillValid(result);
      act(() => result.current.setEmail('jane.example.com'));

      await submit(result);

      expect(result.current.fieldError).toBe('Please enter a valid email address.');
      expect(api.createUser).not.toHaveBeenCalled();
    });

    it('rejects a password shorter than 8 characters', async () => {
      const { result } = setup();
      fillValid(result);
      act(() => result.current.setPassword('short12'));

      await submit(result);

      expect(result.current.fieldError).toBe('Password must be at least 8 characters.');
      expect(api.createUser).not.toHaveBeenCalled();
    });
  });

  describe('submit', () => {
    it('creates the user with trimmed name/email, untouched password and default status', async () => {
      const { result, props } = setup();
      fillValid(result);

      await submit(result);

      expect(api.createUser).toHaveBeenCalledWith({
        name: 'Jane Doe',
        email: 'jane@example.com',
        password: 'password1',
        status: 'ACTIVE',
      });
      expect(props.onCreated).toHaveBeenCalledTimes(1);
      expect(result.current.submitting).toBe(false);
      expect(result.current.fieldError).toBeNull();
    });

    it('includes roleId and status only when chosen', async () => {
      const { result } = setup();
      fillValid(result);
      act(() => {
        result.current.setRoleId('r-admin');
        result.current.setStatus('INACTIVE');
      });

      await submit(result);

      expect(api.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ roleId: 'r-admin', status: 'INACTIVE' })
      );
    });

    it('shows an inline conflict error on 409 without calling onError', async () => {
      api.createUser.mockRejectedValue({ response: { status: 409, data: {} } });
      const { result, props } = setup();
      fillValid(result);

      await submit(result);

      expect(result.current.conflictError).toBe('Email already exists.');
      expect(props.onError).not.toHaveBeenCalled();
      expect(props.onCreated).not.toHaveBeenCalled();
      expect(result.current.submitting).toBe(false);
    });

    it('shows other failures in the form and reports them through onError', async () => {
      api.createUser.mockRejectedValue(new Error('server exploded'));
      const { result, props } = setup();
      fillValid(result);

      await submit(result);

      expect(props.onError).toHaveBeenCalledWith('server exploded');
      expect(result.current.submitError).toBe('server exploded');
      expect(result.current.conflictError).toBeNull();
    });

    it('does nothing without write permission', async () => {
      const { result } = setup({ canWrite: false });
      fillValid(result);

      await submit(result);

      expect(api.createUser).not.toHaveBeenCalled();
      expect(result.current.fieldError).toBeNull();
    });

    it('ignores a second submit while the first is in flight', async () => {
      let resolveCreate!: () => void;
      api.createUser.mockReturnValue(new Promise<void>((r) => (resolveCreate = r)));
      const { result } = setup();
      fillValid(result);

      let first!: Promise<void>;
      act(() => {
        first = result.current.onSubmit();
      });
      expect(result.current.submitting).toBe(true);

      await act(async () => {
        await result.current.onSubmit();
      });
      expect(api.createUser).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveCreate();
        await first;
      });
      expect(result.current.submitting).toBe(false);
    });
  });

  it('resets every field each time the modal is reopened', async () => {
    api.createUser.mockRejectedValue({ response: { status: 409 } });
    const { result, rerender, props } = setup();
    fillValid(result);
    act(() => {
      result.current.setRoleId('r-admin');
      result.current.setShowPassword(true);
    });
    await submit(result);
    expect(result.current.conflictError).not.toBeNull();

    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true });

    expect(result.current).toMatchObject({
      name: '',
      email: '',
      password: '',
      status: 'ACTIVE',
      roleId: '',
      showPassword: false,
      fieldError: null,
      conflictError: null,
    });
  });
});
