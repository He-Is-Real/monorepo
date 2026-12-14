'use client';

import { Button, Notice } from '@heisreal/web-ui';
import { ErrorReference } from '@/components/errors/error-reference';
import { referenceOf } from '@/lib/reference';
import { DraftConflict } from './draft-conflict';
import type { UnsentNotice as Notified } from './draft-unsent';

/**
 * "Share my …" put a draft away whose last changes still hadn't reached us after the quiet tries
 * (REQ-SHR-169, DH4): the new story's first step says so, with Try again and the failed save's
 * reference; or, once refused as changed elsewhere, asks to reload. Never the story's title or
 * words (REQ-ERR-032). The database restarting is named at the bottom of the screen, as for
 * every failed save (REQ-ERR-025).
 */
export function UnsentNotice({ unsent }: { unsent: Notified }) {
  if (!unsent.shown) return null;
  // Changed elsewhere (REQ-SAV-001, REQ-ERR-016): the usual ask to reload stays, and nothing
  // of that draft is sent again; Reload drops this tab's copy, the new story stays.
  if (unsent.shown.changed)
    return (
      <div className="mb-6" data-unsent="">
        <DraftConflict
          draft={{
            reload: unsent.reload,
            error: unsent.shown.unread?.message ?? null,
            errorReference: unsent.shown.unread?.reference ?? null,
          }}
        />
      </div>
    );
  return (
    <Notice kind="warning" role="alert" className="mb-6" data-unsent="">
      <p>Your last changes to your draft haven’t been saved yet.</p>
      <Button
        type="button"
        variant="outline"
        wrap
        className="mt-3"
        disabled={unsent.busy}
        onClick={() => void unsent.tryAgain()}
      >
        Try again
      </Button>
      <ErrorReference
        reference={referenceOf(unsent.shown.error)}
        className="mt-1"
      />
    </Notice>
  );
}
