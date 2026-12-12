import { useCallback, useState } from 'react';
import Modal from './Modal';
import { createRole, updateRole, type Role } from '../api/roles';
import { getApiErrorMessage } from '../api/client';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';

// Detects whether an API failure is a conflict response.
function isConflictError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status === 409;
}

// Detects whether an API failure is a not-found response.
function isNotFoundError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status === 404;
}

// Renders the create and edit role modal workflow.
export default function RoleModal(props: {
  open: boolean;
  mode: 'create' | 'edit';
  initialRole?: Role | null;
  canCreate: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  onError: (msg: string) => void;
}) {
  const { open, mode, initialRole, canCreate, canEdit, onClose, onSuccess, onError } = props;

  const canSubmit = mode === 'create' ? canCreate : canEdit;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [notFoundError, setNotFoundError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Reset the form whenever the modal opens or its target changes (adjusting state
  // during render, so stale values are never shown for a frame).
  const [resetKey, setResetKey] = useState<{
    open: boolean;
    mode: typeof mode;
    initialRole: typeof initialRole;
  }>({ open: false, mode, initialRole: null });
  if (resetKey.open !== open || resetKey.mode !== mode || resetKey.initialRole !== initialRole) {
    setResetKey({ open, mode, initialRole });
    if (open) {
      const editing = mode === 'edit' && initialRole;
      setName(editing ? (initialRole.name ?? '') : '');
      setDescription(editing ? (initialRole.description ?? '') : '');
      setSubmitting(false);
      setFieldError(null);
      setConflictError(null);
      setNotFoundError(null);
      setSubmitError(null);
    }
  }

  const onSubmit = useCallback(async () => {
    if (!canSubmit || submitting) return;

    setFieldError(null);
    setConflictError(null);
    setNotFoundError(null);
    setSubmitError(null);

    const trimmedName = name.trim();
    const trimmedDescription = description.trim();

    if (!trimmedName) {
      setFieldError('Role name is required.');
      return;
    }
    if (trimmedName.length < 2) {
      setFieldError('Role name must be at least 2 characters.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'create') {
        await createRole({
          name: trimmedName,
          ...(trimmedDescription ? { description: trimmedDescription } : {}),
        });
      } else {
        if (!initialRole) {
          setFieldError('No role selected.');
          return;
        }

        // Always send the description on edit: an empty string tells the API to clear it.
        await updateRole(initialRole.id, {
          name: trimmedName,
          description: trimmedDescription,
        });
      }

      await onSuccess();
    } catch (err) {
      if (isConflictError(err)) {
        setConflictError('Role name already exists.');
      } else if (mode === 'edit' && isNotFoundError(err)) {
        setNotFoundError('Role not found.');
      } else {
        // Shown inside the dialog, which stays open so the user can retry or cancel.
        const msg = getApiErrorMessage(
          err,
          mode === 'create' ? 'Failed to create role.' : 'Failed to update role.'
        );
        setSubmitError(msg);
        onError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  }, [canSubmit, description, initialRole, mode, name, onError, onSuccess, submitting]);

  const title = mode === 'create' ? 'Create role' : 'Edit role';

  return (
    <Modal title={title} isOpen={open} onClose={onClose}>
      {!canSubmit || (mode === 'edit' && !initialRole) ? (
        <div className="space-y-1 text-sm text-slate-500">
          {!canSubmit ? (
            <p>
              {mode === 'create' ? 'Requires roles.write.' : 'Requires roles.write or roles.edit.'}
            </p>
          ) : null}
          {mode === 'edit' && !initialRole ? <p>No role selected.</p> : null}
        </div>
      ) : null}

      <div className="space-y-4">
        <div className="space-y-2">
          <Label>Name</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            type="text"
            disabled={!canSubmit || submitting || (mode === 'edit' && !initialRole)}
            placeholder="e.g. ADMIN"
            className="h-10"
          />
        </div>

        <div className="space-y-2">
          <Label>Description</Label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            type="text"
            disabled={!canSubmit || submitting || (mode === 'edit' && !initialRole)}
            placeholder="Optional"
            className="h-10"
          />
        </div>
      </div>

      {fieldError || conflictError || notFoundError || submitError ? (
        <div className="space-y-3">
          {fieldError ? (
            <Alert variant="destructive">
              <AlertDescription>{fieldError}</AlertDescription>
            </Alert>
          ) : null}
          {conflictError ? (
            <Alert variant="destructive">
              <AlertDescription>{conflictError}</AlertDescription>
            </Alert>
          ) : null}
          {notFoundError ? (
            <Alert variant="destructive">
              <AlertDescription>{notFoundError}</AlertDescription>
            </Alert>
          ) : null}
          {submitError ? (
            <Alert variant="destructive">
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 pt-2">
        <Button variant="outline" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={() => void onSubmit()}
          disabled={!canSubmit || submitting || (mode === 'edit' && !initialRole)}
        >
          {submitting
            ? mode === 'create'
              ? 'Creating…'
              : 'Saving…'
            : mode === 'create'
              ? 'Create'
              : 'Save'}
        </Button>
      </div>
    </Modal>
  );
}
