import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLogRow } from '../../src/api/auditLogs';
import { AuditLogDetailSheet } from '../../src/pages/AuditLogs/AuditLogDetailSheet';

const BASE: AuditLogRow = {
  id: 'a-1',
  createdAt: '2026-12-10T10:00:00Z',
  action: 'USER_UPDATE',
  actorUserId: 'u-9',
  entityType: 'user',
  entityId: 'u-2',
  requestId: 'req-123',
  meta: null,
};

function renderSheet(log: Partial<AuditLogRow> | null) {
  const onCopyRequestId = vi.fn();
  render(
    <AuditLogDetailSheet
      open
      onOpenChange={vi.fn()}
      selectedLog={log ? { ...BASE, ...log } : null}
      onCopyRequestId={onCopyRequestId}
    />
  );
  return { onCopyRequestId };
}

const metaText = () => (document.querySelector('pre') as HTMLElement).textContent;

describe('AuditLogDetailSheet', () => {
  it('shows a placeholder when nothing is selected', () => {
    renderSheet(null);
    expect(screen.getByText('No audit log selected.')).toBeTruthy();
  });

  it('shows the core fields of the selected log', () => {
    renderSheet({});

    expect(screen.getByText('USER_UPDATE')).toBeTruthy();
    expect(screen.getByText('u-9')).toBeTruthy();
    expect(screen.getByText('user')).toBeTruthy();
    expect(screen.getByText('• u-2', { exact: false })).toBeTruthy();
  });

  it('prefers the actor email and name over the raw user id', () => {
    renderSheet({ actor: { id: 'u-9', email: 'eve@example.com', name: 'Eve' } });
    expect(screen.getByText('eve@example.com (Eve)')).toBeTruthy();
  });

  it('copies the request id', () => {
    const { onCopyRequestId } = renderSheet({});
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onCopyRequestId).toHaveBeenCalledWith('req-123');
  });

  it('hides the Copy button when there is no request id', () => {
    renderSheet({ requestId: null });
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  it('shows IP and user agent rows only when the fields are present', () => {
    renderSheet({ ipAddress: null, userAgent: 'curl/8.0' });

    expect(screen.getByText('IP address')).toBeTruthy();
    expect(screen.getByText('curl/8.0')).toBeTruthy();
  });

  it('omits IP and user agent rows when the API does not send them', () => {
    renderSheet({});

    expect(screen.queryByText('IP address')).toBeNull();
    expect(screen.queryByText('User agent')).toBeNull();
  });

  describe('meta', () => {
    it('shows a dash for null meta', () => {
      renderSheet({ meta: null });
      expect(metaText()).toBe('-');
    });

    it('pretty-prints object meta', () => {
      renderSheet({ meta: { changed: ['name'], by: 'admin' } });
      expect(metaText()).toBe(JSON.stringify({ changed: ['name'], by: 'admin' }, null, 2));
    });

    it('parses and pretty-prints JSON strings', () => {
      renderSheet({ meta: ' {"a":1} ' });
      expect(metaText()).toBe('{\n  "a": 1\n}');
    });

    it('shows non-JSON strings as-is', () => {
      renderSheet({ meta: 'plain text note' });
      expect(metaText()).toBe('plain text note');
    });
  });

  describe('actor role', () => {
    it.each([
      [{ actorRole: ' Admin ', roleName: 'Viewer' }, 'Admin'],
      [{ roleName: 'Editor', role: 'Viewer' }, 'Editor'],
      [{ role: 'Viewer' }, 'Viewer'],
      [{ roles: ['', 42, ' Support '] }, 'Support'],
    ])('picks the role from meta %j', (meta, expected) => {
      renderSheet({ meta });
      expect(screen.getByText(`Role: ${expected}`)).toBeTruthy();
    });

    it.each([[null], ['a string'], [{ actorRole: '   ', roles: [] }]])(
      'shows no role for meta %j',
      (meta) => {
        renderSheet({ meta });
        expect(screen.queryByText(/^Role:/)).toBeNull();
      }
    );
  });
});
