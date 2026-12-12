import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SelectionSummary } from '../../src/components/AssignPermissionsModal/SelectionSummary';

// Reads the number shown under a summary tile label ("Selected", "Initial").
function tileValue(label: string) {
  return screen.getByText(label).nextElementSibling?.textContent;
}

describe('SelectionSummary', () => {
  it('shows the selected and the initial counts separately', () => {
    render(
      <SelectionSummary
        selectedIds={['p-1', 'p-2', 'p-3']}
        initialIds={['p-1', 'p-2']}
        hasChanges
        selectedPermissions={[
          { id: 'p-1', key: 'users.read', description: null },
          { id: 'p-2', key: 'audit.read', description: null },
          { id: 'p-3', key: 'roles.read', description: null },
        ]}
      />
    );

    expect(tileValue('Selected')).toBe('3');
    expect(tileValue('Initial')).toBe('2');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(screen.getByText('roles.read')).toBeTruthy();
  });

  it('shows an empty state with no selection', () => {
    render(
      <SelectionSummary
        selectedIds={[]}
        initialIds={[]}
        hasChanges={false}
        selectedPermissions={[]}
      />
    );

    expect(tileValue('Initial')).toBe('0');
    expect(screen.getByText('No changes yet')).toBeTruthy();
    expect(screen.getByText('No permissions selected yet.')).toBeTruthy();
  });
});
