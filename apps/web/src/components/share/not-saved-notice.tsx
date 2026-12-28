'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@heisreal/web-ui';
import { ErrorReference } from '@/components/errors/error-reference';
import { useOffline } from '@/components/offline/offline-line';
import { isNoAnswer } from '@/lib/api-user';
import { newReference, referenceOf } from '@/lib/reference';
import { problemText } from '@/lib/try-again-later';
import {
  isRefused,
  leftError,
  personActed,
  sendNow,
  willTryAgain,
} from './draft-retry';
import { canCreate } from './draft-save';
import { onSendEnded, underway } from './draft-sends';
import { readStored } from './draft-storage';
import { draftsToSend } from './leave-warning';
import { nextText, NOT_SAVED } from './save-and-exit';
import { draftInAddress } from './share-loaded';
import type { Step } from './share-steps';

/**
 * Words whose last try failed (REQ-ERR-049): of any draft kept in this tab, open or put away, on
 * Share's first step, where people look for their story; of the open story (`only`) on its own
 * steps with no save status. It stays until they are saved, also
 * while "Try again" goes through its own tries. Refused words (REQ-ERR-038) and ones not complete
 * enough to save have no such message. Never the story's title or words (REQ-ERR-032).
 */

/** `owner`'s drafts it is about (null: a story not created yet). */
const leftOf = (owner: string) =>
  draftsToSend(owner).filter((id) => {
    const kept = readStored(owner, id);
    return (
      leftError(owner, id) !== undefined &&
      !isRefused(owner, id) &&
      !!kept &&
      canCreate(kept.local, kept.format)
    );
  });

function NotSavedNotice({
  owner,
  only,
}: {
  owner: string;
  /** The one draft to speak of (null: a story not created yet); left out: every one. */
  only?: string | null;
}) {
  const [, render] = useState(0);
  const [busy, setBusy] = useState(false);
  const offline = useOffline();
  /** For a failure that carries no reference: the same one each time it is shown. */
  const fresh = useRef<{ error: unknown; reference: string }>(undefined);
  useEffect(
    () =>
      onSendEnded(() => {
        setBusy(false);
        render((n) => n + 1);
      }),
    [],
  );
  const left = leftOf(owner).filter((id) => only === undefined || id === only);
  if (left.length === 0) return null;
  const waits = left.find((id) => !willTryAgain(owner, id));
  const next = nextText(waits === undefined, offline);
  const error = leftError(owner, waits ?? left[0]);
  if (!fresh.current || fresh.current.error !== error)
    fresh.current = { error, reference: newReference() };
  const tryAgain = () => {
    for (const id of left) {
      personActed(owner, id);
      sendNow(owner, id);
    }
    setBusy(left.some((id) => underway(owner, id)));
  };
  return (
    <Notice kind="warning" role="alert" className="mb-6" data-not-saved="">
      <p>{problemText(isNoAnswer(error), next)}</p>
      {(busy || next === NOT_SAVED) && (
        <Button
          type="button"
          variant="outline"
          wrap
          className="mt-3"
          disabled={busy}
          onClick={tryAgain}
        >
          Try again
        </Button>
      )}
      <ErrorReference
        reference={referenceOf(error) ?? fresh.current.reference}
        className="mt-1"
      />
    </Notice>
  );
}

/** The notice on each step without a save status (the others have it: save-and-exit.tsx). */
export function NotSavedOnStep({
  owner,
  step,
  openAs,
  putAway,
}: {
  owner: string;
  step: Step;
  /** The draft open on the page (null: a story not created yet). */
  openAs: string | null;
  /** The draft "Share my …"'s notice speaks of now (draft-unsent.ts). */
  putAway: { draftId: string | null } | null;
}) {
  if (step === 'choose') return <NotSavedNotice owner={owner} />;
  if (step === 'prepare') return <NotSavedNotice owner={owner} only={openAs} />;
  if (step !== 'consent') return null;
  // The consent can come before the draft it is asked for is on the page: the address names it.
  const asked = draftInAddress() ?? openAs;
  // That step can show "Share my …"'s own notice about the same words (REQ-SHR-170).
  if (putAway && putAway.draftId === asked) return null;
  return <NotSavedNotice owner={owner} only={asked} />;
}
