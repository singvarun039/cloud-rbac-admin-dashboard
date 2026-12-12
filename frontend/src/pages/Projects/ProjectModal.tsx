import { useId, useState } from 'react';
import Modal from '../../components/Modal';
import { Alert, AlertDescription } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { getApiErrorMessage } from '../../api/client';
import { createProject, updateProject, type Project } from '../../api/projects';
import type { User } from '../../api/users';

// Select value for "no owner".
const NO_OWNER = '__none__';

function statusOf(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status;
}

// Creates a project, or renames / reassigns an existing one.
export function ProjectModal(props: {
  open: boolean;
  project: Project | null;
  users: User[];
  canSubmit: boolean;
  onClose: () => void;
  onSaved: (mode: 'create' | 'edit') => Promise<void> | void;
  onError: (msg: string) => void;
}) {
  const { open, project, users, canSubmit, onClose, onSaved, onError } = props;
  const mode = project ? 'edit' : 'create';
  const id = useId();

  const [name, setName] = useState('');
  const [ownerId, setOwnerId] = useState(NO_OWNER);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Reset the form whenever the dialog opens or its target changes (adjusting state during render).
  const [resetKey, setResetKey] = useState<{ open: boolean; project: Project | null }>({
    open: false,
    project: null,
  });
  if (resetKey.open !== open || resetKey.project !== project) {
    setResetKey({ open, project });
    if (open) {
      setName(project?.name ?? '');
      setOwnerId(project?.ownerId ?? NO_OWNER);
      setSubmitting(false);
      setFormError(null);
    }
  }

  // Keep the current owner selectable even if they are not in the loaded user list.
  const ownerOptions =
    project?.ownerId && !users.some((u) => u.id === project.ownerId)
      ? [...users, { id: project.ownerId, email: project.ownerId } as User]
      : users;
  const showOwner = users.length > 0 || Boolean(project?.ownerId);

  async function onSubmit() {
    if (!canSubmit || submitting) return;
    setFormError(null);

    const trimmedName = name.trim().replace(/\s+/g, ' ');
    if (!trimmedName) {
      setFormError('Project name is required.');
      return;
    }

    const nextOwner = ownerId === NO_OWNER ? null : ownerId;

    setSubmitting(true);
    try {
      if (project) {
        const payload: { name?: string; ownerId?: string | null } = {};
        if (trimmedName !== project.name) payload.name = trimmedName;
        if (nextOwner !== (project.ownerId ?? null)) payload.ownerId = nextOwner;
        if (Object.keys(payload).length === 0) {
          onClose();
          return;
        }
        await updateProject(project.id, payload);
      } else {
        await createProject({ name: trimmedName, ...(nextOwner ? { ownerId: nextOwner } : {}) });
      }
      await onSaved(mode);
    } catch (err) {
      const status = statusOf(err);
      if (status === 409) {
        setFormError('A project with this name already exists.');
      } else if (status === 404 && project) {
        setFormError('This project no longer exists or has been archived.');
      } else {
        const msg = getApiErrorMessage(
          err,
          project ? 'Failed to update project.' : 'Failed to create project.'
        );
        setFormError(msg);
        onError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const disabled = !canSubmit || submitting;

  return (
    <Modal title={project ? 'Edit project' : 'Create project'} isOpen={open} onClose={onClose}>
      {!canSubmit ? (
        <p className="text-sm text-slate-500">
          {project ? 'Requires projects.write or projects.edit.' : 'Requires projects.write.'}
        </p>
      ) : null}

      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            type="text"
            disabled={disabled}
            className="h-10"
          />
        </div>

        {showOwner ? (
          <div className="space-y-2">
            <Label htmlFor={`${id}-owner`}>Owner</Label>
            <Select value={ownerId} onValueChange={setOwnerId} disabled={disabled}>
              <SelectTrigger id={`${id}-owner`} className="h-10 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_OWNER}>No owner</SelectItem>
                {ownerOptions.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {formError ? (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex justify-end gap-2 pt-2">
        <Button variant="outline" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void onSubmit()} disabled={disabled}>
          {submitting ? 'Saving…' : project ? 'Save' : 'Create'}
        </Button>
      </div>
    </Modal>
  );
}
