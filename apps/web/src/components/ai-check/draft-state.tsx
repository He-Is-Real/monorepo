import type { ReactNode } from 'react';
import type { ApiUser } from '@/lib/api-user';
import { Button, Text } from '@heisreal/web-ui';
import type { Status } from './save-step';
import type { Newer, Standing, StoredDraft } from './draft-keeper';
import { useStoredDraft, useUnloadWarning } from './use-stored-draft';

/** What storing the draft is doing, in the story form's words, or why it failed. */
function DraftState({
  saving,
  stored,
  problem,
  onRetry,
}: {
  saving: boolean;
  /** The words on the page are stored. */
  stored: boolean;
  problem: ReactNode;
  onRetry: () => void;
}) {
  return (
    <>
      <Text
        as="div"
        role="status"
        size="small"
        tone={problem && !saving ? 'danger' : 'quiet'}
        // A line from the start, so the bar's buttons don't move as the words come.
        className="min-h-[1lh]"
        data-draft-state=""
      >
        {saving ? 'Saving…' : stored ? 'Draft saved' : problem}
      </Text>
      {problem && !saving && (
        <Button
          type="button"
          variant="outline"
          wrap
          className="mt-1"
          onClick={onRetry}
        >
          Try again
        </Button>
      )}
    </>
  );
}

/** The page's draft: kept at api-admin by itself, with the browser's warning while it isn't yet. */
export function usePageDraft(
  client: ApiUser,
  start: StoredDraft | null,
  /** The version the page shows as the one in use. */
  saved: { id: string } | null,
  standing: Omit<Standing, 'off'>,
  /** The page differs from the version in use. */
  unsaved: boolean,
  status: Status,
  newer: Newer,
) {
  const saving = status.kind === 'busy';
  const draft = useStoredDraft(
    client,
    start,
    saved?.id,
    { ...standing, off: saving || status.kind === 'saved' },
    newer,
  );
  // A discarded draft is there until api-admin has cleared it, though the page shows no changes.
  const canClear = standing.live !== null && status.kind !== 'saved';
  useUnloadWarning(
    draft.saving || saving || ((unsaved || canClear) && !draft.isStored),
    draft.storeNow,
  );
  return {
    /** The newest draft api-admin is known to have. */
    known: draft.draft,
    idOf: draft.idOf,
    discard: () => void draft.discard(),
    /** What storing it is doing; nothing before the first version, when no draft comes back. */
    line: standing.live !== null && (
      <DraftState
        saving={draft.saving}
        stored={unsaved && draft.isStored}
        problem={draft.problem}
        // Clears it again when the page has no changes.
        onRetry={() => void draft.store()}
      />
    ),
  };
}
