'use client';

import { Button, Notice } from '@heisreal/web-ui';
import { ErrorReference } from '@/components/errors/error-reference';
import type { Draft } from './use-draft';

/**
 * A save of the person's draft was refused because the story changed in another tab or window
 * (a `412`). As on the staff pages, nothing is merged or overwritten: the person reloads, which
 * puts the latest version on the page and drops this page's unsaved changes (REQ-SAV-001, D70).
 * The text on screen stays until they do.
 */
export function DraftConflict({
  draft,
}: {
  draft: Pick<Draft, 'reload' | 'error' | 'errorReference'>;
}) {
  return (
    <Notice kind="danger" role="alert">
      <p>
        This story was changed in another tab or window. Reload to see the
        latest version.
      </p>
      {draft.error && <p className="mt-2">{draft.error}</p>}
      {draft.errorReference && (
        <ErrorReference reference={draft.errorReference} className="mt-1" />
      )}
      <Button
        type="button"
        wrap
        className="mt-3"
        onClick={() => void draft.reload()}
      >
        Reload
      </Button>
    </Notice>
  );
}
