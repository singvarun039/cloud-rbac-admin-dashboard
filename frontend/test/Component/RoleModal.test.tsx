import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../../src/api/roles';
import RoleModal from '../../src/components/RoleModal';

const api = vi.hoisted(() => ({
  createRole: vi.fn(),
  updateRole: vi.fn(),
}));

vi.mock('../../src/api/roles', () => api);

const ROLE: Role = { id: 'r-1', name: 'Auditor', description: 'Reads audit logs' };

type Props = Parameters<typeof RoleModal>[0];

function renderModal(overrides: Partial<Props> = {}) {
  const props: Props = {
    open: true,
    mode: 'create',
    initialRole: null,
    canCreate: true,
    canEdit: true,
    onClose: vi.fn(),
    onSuccess: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    ...overrides,
  };
  const utils = render(<RoleModal {...props} />);
  return { ...utils, props, rerender: (p: Partial<Props>) => utils.rerender(<RoleModal {...props} {...p} />) };
}

const nameInput = () => screen.getByPlaceholderText('e.g. ADMIN') as HTMLInputElement;
const descriptionInput = () => screen.getByPlaceholderText('Optional') as HTMLInputElement;

function type(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function clickButton(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('RoleModal', () => {
  beforeEach(() => {
    api.createRole.mockReset().mockResolvedValue(ROLE);
    api.updateRole.mockReset().mockResolvedValue(ROLE);
  });

  describe('create mode', () => {
    it('starts empty with a "Create role" title', () => {
      renderModal();

      expect(screen.getByRole('heading', { name: 'Create role' })).toBeTruthy();
      expect(nameInput().value).toBe('');
      expect(descriptionInput().value).toBe('');
    });

    it('requires a name', async () => {
      renderModal();
      type(nameInput(), '   ');

      await clickButton('Create');

      expect(screen.getByText('Role name is required.')).toBeTruthy();
      expect(api.createRole).not.toHaveBeenCalled();
    });

    it('requires at least 2 characters after trimming', async () => {
      renderModal();
      type(nameInput(), ' A ');

      await clickButton('Create');

      expect(screen.getByText('Role name must be at least 2 characters.')).toBeTruthy();
      expect(api.createRole).not.toHaveBeenCalled();
    });

    it('creates with the trimmed name and omits an empty description', async () => {
      const { props } = renderModal();
      type(nameInput(), '  Auditor ');
      type(descriptionInput(), '   ');

      await clickButton('Create');

      expect(api.createRole).toHaveBeenCalledWith({ name: 'Auditor' });
      expect(props.onSuccess).toHaveBeenCalledTimes(1);
    });

    it('includes a trimmed description when provided', async () => {
      renderModal();
      type(nameInput(), 'Auditor');
      type(descriptionInput(), '  Reads audit logs ');

      await clickButton('Create');

      expect(api.createRole).toHaveBeenCalledWith({
        name: 'Auditor',
        description: 'Reads audit logs',
      });
    });

    it('shows "Creating…" and disables the form while submitting', async () => {
      let resolve!: () => void;
      api.createRole.mockReturnValue(new Promise<void>((r) => (resolve = r)));
      renderModal();
      type(nameInput(), 'Auditor');

      await clickButton('Create');

      const busy = screen.getByRole('button', { name: 'Creating…' }) as HTMLButtonElement;
      expect(busy.disabled).toBe(true);
      expect(nameInput().disabled).toBe(true);

      await act(async () => resolve());
      expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
    });

    it('shows a duplicate-name error inline on 409', async () => {
      api.createRole.mockRejectedValue({ response: { status: 409 } });
      const { props } = renderModal();
      type(nameInput(), 'Admin');

      await clickButton('Create');

      expect(screen.getByText('Role name already exists.')).toBeTruthy();
      expect(props.onError).not.toHaveBeenCalled();
      expect(props.onSuccess).not.toHaveBeenCalled();
    });

    it('treats 404 on create as a generic error', async () => {
      api.createRole.mockRejectedValue(new Error('Not found'));
      const { props } = renderModal();
      type(nameInput(), 'Auditor');

      await clickButton('Create');

      expect(props.onError).toHaveBeenCalledWith('Not found');
      expect(screen.queryByText('Role not found.')).toBeNull();
    });

    it('explains the missing permission and disables the form without roles.write', () => {
      renderModal({ canCreate: false });

      expect(screen.getByText('Requires roles.write.')).toBeTruthy();
      expect(nameInput().disabled).toBe(true);
      expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    });
  });

  describe('edit mode', () => {
    it('pre-fills from the selected role with an "Edit role" title', () => {
      renderModal({ mode: 'edit', initialRole: ROLE });

      expect(screen.getByRole('heading', { name: 'Edit role' })).toBeTruthy();
      expect(nameInput().value).toBe('Auditor');
      expect(descriptionInput().value).toBe('Reads audit logs');
    });

    it('updates the role with trimmed values', async () => {
      const { props } = renderModal({ mode: 'edit', initialRole: ROLE });
      type(nameInput(), ' Senior Auditor ');
      type(descriptionInput(), ' Reads everything ');

      await clickButton('Save');

      expect(api.updateRole).toHaveBeenCalledWith('r-1', {
        name: 'Senior Auditor',
        description: 'Reads everything',
      });
      expect(props.onSuccess).toHaveBeenCalledTimes(1);
    });

    // Regression: an empty description used to be omitted, so clearing it was a silent no-op.
    it('sends an empty description so the API clears it', async () => {
      renderModal({ mode: 'edit', initialRole: ROLE });
      type(descriptionInput(), '   ');

      await clickButton('Save');

      expect(api.updateRole).toHaveBeenCalledWith('r-1', { name: 'Auditor', description: '' });
    });

    it('shows "Role not found." inline on 404', async () => {
      api.updateRole.mockRejectedValue({ response: { status: 404 } });
      const { props } = renderModal({ mode: 'edit', initialRole: ROLE });

      await clickButton('Save');

      expect(screen.getByText('Role not found.')).toBeTruthy();
      expect(props.onError).not.toHaveBeenCalled();
    });

    it('shows a duplicate-name error inline on 409', async () => {
      api.updateRole.mockRejectedValue({ response: { status: 409 } });
      renderModal({ mode: 'edit', initialRole: ROLE });

      await clickButton('Save');

      expect(screen.getByText('Role name already exists.')).toBeTruthy();
    });

    it('reports other failures with the API message', async () => {
      api.updateRole.mockRejectedValue(new Error('Cannot rename a system role.'));
      const { props } = renderModal({ mode: 'edit', initialRole: ROLE });

      await clickButton('Save');

      expect(props.onError).toHaveBeenCalledWith('Cannot rename a system role.');
    });

    it('disables the form when no role is selected', () => {
      renderModal({ mode: 'edit', initialRole: null });

      expect(screen.getByText('No role selected.')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('explains the missing permission without roles.write or roles.edit', () => {
      renderModal({ mode: 'edit', initialRole: ROLE, canEdit: false });

      expect(screen.getByText('Requires roles.write or roles.edit.')).toBeTruthy();
      expect(nameInput().disabled).toBe(true);
    });
  });

  it('clears errors and edits when reopened', async () => {
    api.createRole.mockRejectedValue({ response: { status: 409 } });
    const { rerender } = renderModal();
    type(nameInput(), 'Admin');
    await clickButton('Create');
    expect(screen.getByText('Role name already exists.')).toBeTruthy();

    rerender({ open: false });
    rerender({ open: true });

    expect(screen.queryByText('Role name already exists.')).toBeNull();
    expect(nameInput().value).toBe('');
  });

  it('calls onClose from the Cancel button', () => {
    const { props } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(props.onClose).toHaveBeenCalled();
  });
});
