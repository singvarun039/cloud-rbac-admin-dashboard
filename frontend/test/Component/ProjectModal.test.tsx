import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../src/api/projects';
import type { User } from '../../src/api/users';
import { ProjectModal } from '../../src/pages/Projects/ProjectModal';
import { ProjectsTable } from '../../src/pages/Projects/ProjectsTable';

const api = vi.hoisted(() => ({
  createProject: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock('../../src/api/projects', () => api);

const USERS: User[] = [
  { id: 'u-1', name: 'Ada', email: 'ada@example.com', status: 'ACTIVE' },
  { id: 'u-2', name: 'Bob', email: 'bob@example.com', status: 'ACTIVE' },
];

const APOLLO: Project = {
  id: 'p-1',
  name: 'Apollo',
  ownerId: 'u-1',
  isArchived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

function apiError(status: number, message = 'Server says no') {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: { status, data: { ok: false, error: { code: 'X', message } } },
  });
}

describe('ProjectModal', () => {
  type Props = Parameters<typeof ProjectModal>[0];

  function renderModal(overrides: Partial<Props> = {}) {
    const props: Props = {
      open: true,
      project: null,
      users: USERS,
      canSubmit: true,
      onClose: vi.fn(),
      onSaved: vi.fn().mockResolvedValue(undefined),
      onError: vi.fn(),
      ...overrides,
    };
    const utils = render(<ProjectModal {...props} />);
    const rerender = (p: Partial<Props>) => utils.rerender(<ProjectModal {...props} {...p} />);
    return { ...utils, props, rerender };
  }

  const dialog = () => screen.getByRole('dialog');
  const nameInput = () => within(dialog()).getByLabelText('Name') as HTMLInputElement;
  const setName = (value: string) => fireEvent.change(nameInput(), { target: { value } });

  async function click(name: string | RegExp) {
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name }));
    });
  }

  beforeEach(() => {
    api.createProject.mockReset().mockResolvedValue(APOLLO);
    api.updateProject.mockReset().mockResolvedValue(APOLLO);
  });

  it('creates with a normalized name and no owner by default', async () => {
    const { props } = renderModal();
    expect(screen.getByRole('heading', { name: 'Create project' })).toBeTruthy();
    expect(within(dialog()).getByRole('combobox', { name: 'Owner' }).textContent).toContain(
      'No owner'
    );

    setName('  Billing   Service ');
    await click('Create');

    expect(api.createProject).toHaveBeenCalledWith({ name: 'Billing Service' });
    expect(props.onSaved).toHaveBeenCalledWith('create');
  });

  it('requires a name and sends nothing without one', async () => {
    const { props } = renderModal();

    setName('   ');
    await click('Create');

    expect(within(dialog()).getByText('Project name is required.')).toBeTruthy();
    expect(api.createProject).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it('pre-fills an edit and sends only the changed name', async () => {
    const { props } = renderModal({ project: APOLLO });
    expect(nameInput().value).toBe('Apollo');
    expect(within(dialog()).getByRole('combobox', { name: 'Owner' }).textContent).toContain(
      'ada@example.com'
    );

    setName('Apollo 2');
    await click('Save');

    expect(api.updateProject).toHaveBeenCalledWith('p-1', { name: 'Apollo 2' });
    expect(props.onSaved).toHaveBeenCalledWith('edit');
  });

  it('closes without a request when nothing changed', async () => {
    const { props } = renderModal({ project: APOLLO });

    setName('  Apollo ');
    await click('Save');

    expect(api.updateProject).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it('keeps an owner who is missing from the user list selectable', () => {
    renderModal({ project: { ...APOLLO, ownerId: 'u-gone' } });

    expect(within(dialog()).getByRole('combobox', { name: 'Owner' }).textContent).toContain(
      'u-gone'
    );
  });

  it('hides the owner field when no users are available and the project has no owner', () => {
    renderModal({ users: [] });

    expect(within(dialog()).queryByRole('combobox', { name: 'Owner' })).toBeNull();
  });

  it('shows a taken name inside the dialog without reporting a generic error', async () => {
    api.createProject.mockRejectedValue(apiError(409));
    const { props } = renderModal();

    setName('Apollo');
    await click('Create');

    expect(within(dialog()).getByText('A project with this name already exists.')).toBeTruthy();
    expect(props.onError).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it('explains a 404 on edit as an archived or missing project', async () => {
    api.updateProject.mockRejectedValue(apiError(404));
    renderModal({ project: APOLLO });

    setName('Apollo 3');
    await click('Save');

    expect(
      within(dialog()).getByText('This project no longer exists or has been archived.')
    ).toBeTruthy();
  });

  it('shows other server errors inline and reports them', async () => {
    api.createProject.mockRejectedValue(apiError(500, 'Database is not ready'));
    const { props } = renderModal();

    setName('Apollo');
    await click('Create');

    expect(within(dialog()).getByText('Database is not ready')).toBeTruthy();
    expect(props.onError).toHaveBeenCalledWith('Database is not ready');
    // The form stays filled for a retry.
    expect(nameInput().value).toBe('Apollo');
  });

  it('disables the form and explains why without permission', () => {
    renderModal({ canSubmit: false, project: APOLLO });

    expect(within(dialog()).getByText('Requires projects.write or projects.edit.')).toBeTruthy();
    expect(nameInput().disabled).toBe(true);
    expect(
      (within(dialog()).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('resets the form when it is reopened', async () => {
    const { rerender } = renderModal();
    setName('Draft');
    api.createProject.mockRejectedValue(apiError(409));
    await click('Create');

    rerender({ open: false });
    rerender({ open: true });

    expect(nameInput().value).toBe('');
    expect(within(dialog()).queryByText('A project with this name already exists.')).toBeNull();
  });
});

describe('ProjectsTable', () => {
  type Props = Parameters<typeof ProjectsTable>[0];
  const ARCHIVED: Project = { ...APOLLO, id: 'p-2', name: 'Legacy', isArchived: true };

  function renderTable(overrides: Partial<Props> = {}) {
    const props: Props = {
      projects: [APOLLO, ARCHIVED],
      loading: false,
      canEditProjects: true,
      canWriteProjects: true,
      ownerLabel: (id) => (id === 'u-1' ? 'ada@example.com' : (id ?? '-')),
      onOpenEdit: vi.fn(),
      onRequestArchive: vi.fn(),
      ...overrides,
    };
    render(<ProjectsTable {...props} />);
    return props;
  }

  async function openRowMenu(rowText: string) {
    const row = screen.getByText(rowText).closest('tr') as HTMLElement;
    const trigger = within(row).getByRole('button', { name: /action/i });
    await act(async () => {
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
    });
    return screen.getByRole('menu');
  }

  const row = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

  it('shows owners through ownerLabel and archived state per row', () => {
    renderTable();

    expect(within(row('Apollo')).getByText('ada@example.com')).toBeTruthy();
    expect(within(row('Apollo')).getByText('No')).toBeTruthy();
    expect(within(row('Legacy')).getByText('Yes')).toBeTruthy();
  });

  it('offers Edit and Archive to a writer, and calls back with the project', async () => {
    const props = renderTable();

    const menu = await openRowMenu('Apollo');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((el) => el.textContent?.trim())
    ).toEqual(['Edit', 'Archive']);

    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }));
    });
    expect(props.onRequestArchive).toHaveBeenCalledWith(APOLLO);
  });

  it('offers only Edit with projects.edit', async () => {
    const props = renderTable({ canWriteProjects: false });

    const menu = await openRowMenu('Apollo');
    expect(within(menu).queryByRole('menuitem', { name: 'Archive' })).toBeNull();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    });
    expect(props.onOpenEdit).toHaveBeenCalledWith(APOLLO);
  });

  it('shows no actions for archived rows', () => {
    renderTable();
    expect(within(row('Legacy')).queryByRole('button', { name: /action/i })).toBeNull();
  });

  it('shows no action menus at all without edit or write rights', () => {
    renderTable({ canEditProjects: false, canWriteProjects: false });
    expect(screen.queryAllByRole('button', { name: /action/i })).toHaveLength(0);
  });

  it('shows skeleton rows while loading and a message when empty', () => {
    const { unmount } = render(
      <ProjectsTable
        projects={[]}
        loading
        canEditProjects
        canWriteProjects
        ownerLabel={() => '-'}
        onOpenEdit={vi.fn()}
        onRequestArchive={vi.fn()}
      />
    );
    expect(screen.queryByText('No projects found.')).toBeNull();
    unmount();

    renderTable({ projects: [] });
    expect(screen.getByText('No projects found.')).toBeTruthy();
  });
});
