'use client';

import { type ReactNode, useState } from 'react';
import { useRole } from '@/components/admin/admin-access';
import { Button, Card, DangerZone, Heading, Notice } from '@heisreal/web-ui';
import { type ApiUser } from '@/lib/api-user';
import {
  decisionRefusal,
  type DecisionRoute,
  DONE,
  type ModerationStory,
  NOT_DONE,
  putBackNotice,
  type Refusal,
} from './moderation-api';
import { NoteForm, type Open } from './note-form';

/** A note above the story: what was done, or why the page refreshed. */
export type ReviewNotice = {
  text: ReactNode;
  tone: 'done' | 'refreshed';
} | null;

/**
 * The states with something to decide (a rejection can be overturned); a story
 * being edited is read only.
 */
const DECIDABLE: ModerationStory['status'][] = [
  'pending',
  'approved',
  'hidden',
  'rejected',
];

/**
 * What the moderator can do with the story in its state (Moderators approve, send back,
 * reject, hide and show again; Admins also approve anyway, and delete it in any state after one
 * "This can't be undone" question). Each decision (and Delete) names what the page
 * showed (`reviewTag`). A refusal says why in plain words; when the story moved on (the first decision wins:
 * another moderator decided first) the page says so and refreshes.
 */
export function Decisions({
  story,
  client,
  stale,
  onSettled,
}: {
  story: ModerationStory;
  client: ApiUser;
  /** The story changed since the page read it: every button waits for a reload. */
  stale: boolean;
  onSettled: (notice: ReviewNotice) => void;
}) {
  const isAdmin = useRole() === 'Admin';
  const [open, setOpen] = useState<Open>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = sending || stale;
  const [refusal, setRefusal] = useState<
    (Refusal & { route: DecisionRoute | 'delete' }) | null
  >(null);
  async function decide(route: DecisionRoute, body?: unknown) {
    setSending(true);
    setRefusal(null);
    try {
      await client.command(
        `/v1/moderation/stories/${encodeURIComponent(story.id)}/${route}`,
        { method: 'POST', body, tag: story.reviewTag },
      );
      onSettled(
        route === 'return-to-queue'
          ? putBackNotice(await readAgain())
          : { text: DONE[route], tone: 'done' },
      );
    } catch (err) {
      refused(err, route);
    }
  }
  /** The story as the decision left it; null when it can't be read (the decision still stands). */
  async function readAgain(): Promise<ModerationStory | null> {
    try {
      const { data } = await client.get<ModerationStory>(
        `/v1/moderation/stories/${encodeURIComponent(story.id)}`,
      );
      return data ?? null;
    } catch {
      return null;
    }
  }
  function refused(err: unknown, route: DecisionRoute | 'delete') {
    const why = decisionRefusal(err, story, route, NOT_DONE[route]);
    if (why.refresh) {
      onSettled({ text: why.message, tone: 'refreshed' });
    } else {
      setRefusal({ ...why, route });
      setSending(false);
    }
  }
  /** An Admin's Delete, as the owner's; the page then says it's gone. */
  async function remove() {
    setSending(true);
    setRefusal(null);
    try {
      await client.command(
        `/v1/moderation/stories/${encodeURIComponent(story.id)}`,
        { method: 'DELETE' },
      );
      onSettled({ text: DONE.delete, tone: 'done' });
    } catch (err) {
      refused(err, 'delete');
    }
  }

  const decidable = DECIDABLE.includes(story.status);
  if (!decidable && !isAdmin) return null;

  return (
    <Card
      asChild
      className="mx-auto mt-12 w-full max-w-measure min-w-0 p-4 sm:p-6"
    >
      <section
        aria-labelledby="decide-heading"

        data-decisions={story.status}
      >
        <Heading level={2} id="decide-heading" className="mb-4">
          {decisionsHeading(story.status, decidable)}
        </Heading>
        {!open && decidable && (
          <DecisionButtons
            status={story.status}
            busy={busy}
            decide={(route) => void decide(route)}
            openNote={setOpen}
          />
        )}
        {open && (
          <NoteForm
            kind={open}
            busy={busy}
            onSubmit={(body) => void decide(open, body)}
            onCancel={() => {
              setOpen(null);
              setRefusal(null);
            }}
          />
        )}
        {refusal && (
          <RefusalNotice
            refusal={refusal}
            isAdmin={isAdmin}
            busy={busy}
            goAnyway={(route) => void decide(route, { approveAnyway: true })}
          />
        )}
        {isAdmin && !open && (
          // As changed: an Admin's Delete stands apart from Reject, in the Danger zone;
          // its "Are you sure?" step sits in place of the button.
          <DangerZone
            title="Danger zone (Admins)"
            className={decidable ? 'mt-6' : undefined}
            open={confirmDelete}
            onOpenChange={(next) => {
              setConfirmDelete(next);
              setRefusal(null);
            }}
            disabled={busy}
            busy={sending}
            confirmProps={{ 'data-confirm-delete': '' }}
            question="Delete this story for good?"
            detail={
              <p>
                Its text and any video or audio go too
                {story.status === 'approved'
                  ? ', and it comes off the site'
                  : ''}
                . The person isn’t told, beyond it leaving their submissions.
                This can’t be undone.
              </p>
            }
            confirmLabel={sending ? 'Deleting…' : 'Delete story'}
            onConfirm={() => void remove()}
          />
        )}
      </section>
    </Card>
  );
}

/** The card's heading, by what can be decided in the story's state. */
function decisionsHeading(
  status: ModerationStory['status'],
  decidable: boolean,
): string {
  if (status === 'pending') return 'Your decision';
  if (status === 'rejected') return 'Overturn the rejection';
  if (status === 'hidden') return 'Taken down';
  return decidable ? 'On the site' : 'Admin';
}

/** The decisions the story's state allows: straight away, or after a note (`openNote`). */
function DecisionButtons({
  status,
  busy,
  decide,
  openNote,
}: {
  status: ModerationStory['status'];
  busy: boolean;
  decide: (route: DecisionRoute) => void;
  openNote: (kind: Open) => void;
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {status === 'hidden' && (
        <Button wrap disabled={busy} onClick={() => decide('show')}>
          Show again
        </Button>
      )}
      {(status === 'pending' || status === 'rejected') && (
        <Button wrap disabled={busy} onClick={() => decide('approve')}>
          Approve
        </Button>
      )}
      {['pending', 'hidden', 'rejected'].includes(status) && (
        <Button
          wrap
          variant="caution"
          disabled={busy}
          onClick={() => openNote('request-changes')}
        >
          Send back
        </Button>
      )}
      {(status === 'pending' || status === 'hidden') && (
        <Button
          wrap
          variant="danger"
          disabled={busy}
          onClick={() => openNote('reject')}
        >
          Reject
        </Button>
      )}
      {status === 'rejected' && (
        <Button
          variant="outline"
          wrap
          disabled={busy}
          onClick={() => decide('return-to-queue')}
        >
          Put back in the waiting list
        </Button>
      )}
      {status === 'approved' && (
        <Button
          variant="outline"
          wrap
          disabled={busy}
          onClick={() => openNote('hide')}
        >
          Take down
        </Button>
      )}
    </div>
  );
}

/** Why a decision didn't go through; an Admin may approve or show anyway when `anyway` says so. */
function RefusalNotice({
  refusal,
  isAdmin,
  busy,
  goAnyway,
}: {
  refusal: Refusal & { route: DecisionRoute | 'delete' };
  isAdmin: boolean;
  busy: boolean;
  goAnyway: (route: DecisionRoute) => void;
}) {
  /** Approve or Show again, refused by a wait an Admin may skip. */
  const anywayRoute =
    refusal.anyway && refusal.route !== 'delete' ? refusal.route : null;
  return (
    <Notice
      kind="warning"
      role="alert"
      className="mt-4"
      data-decision-refused=""
    >
      <p>{refusal.message}</p>
      {anywayRoute && isAdmin && refusal.anywayNote && (
        <p className="mt-2" data-anyway-note="">
          {refusal.anywayNote}
        </p>
      )}
      {anywayRoute && isAdmin && (
        <Button
          variant="outline"
          wrap
          className="mt-3"
          disabled={busy}
          onClick={() => goAnyway(anywayRoute)}
        >
          {anywayRoute === 'show' ? 'Show anyway' : 'Approve anyway'}
        </Button>
      )}
    </Notice>
  );
}
