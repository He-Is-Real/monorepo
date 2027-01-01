'use client';

import { TextLink } from '@/components/page/text-link';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AdminAccess } from '@/components/admin/admin-access';
import { emptyAnswer } from '@/components/admin/staff-problem';
import { AiCheckCard } from '@/components/ai-check/ai-check-card';
import { useAiSwitch } from '@/components/ai-check/use-ai-switch';
import { StoryArticle } from '@/components/stories/story-view';
import { Button, Card, Heading, Notice, Text } from '@heisreal/web-ui';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import {
  type ModerationStory,
  moderationProblem,
  sentAt,
  sentBackWords,
  stateLabel,
  type StatusEntry,
  waitsForFile,
  waitWords,
} from './moderation-api';
import { Decisions, type ReviewNotice } from './review-decisions';
import { Sender } from './review-sender';
import { ReviewSharing } from './review-sharing';

type Loaded =
  | { status: 'loading' }
  | { status: 'gone' }
  | { status: 'failed'; message: ReactNode }
  | { status: 'ready'; story: ModerationStory };

/** Why the story can't be approved yet, if it can't. */
type Wait = NonNullable<ModerationStory['approvalWait']> | null;

/**
 * How often an open review page checks whether the story changed (Part 1a: it can be sent back
 * automatically while a moderator has it open), as well as whenever the tab comes back into view.
 */
const RECHECK_MS = 60_000;

/** Each status log entry by what happened (its action). */
const STEP_LABEL: Record<string, string> = {
  sent: 'Sent for review',
  editStarted: 'Taken down to edit',
  changesRequested: 'Sent back',
  approved: 'Approved',
  rejected: 'Rejected',
  hiddenBySystem: 'Hidden while its video or audio can’t play',
  shownBySystem: 'Shown again',
  hiddenByModerator: 'Taken down',
  shownByModerator: 'Shown again',
  returnedToQueue: 'Put back in the waiting list',
  fileReplaced: 'New video or audio file',
  pictureReplaced: 'New picture',
  wordsChanged: 'Words changed',
};

/** An entry's words, given the entries before it and the story's type. */
function stepLabel(
  e: StatusEntry,
  before: StatusEntry[],
  format: ModerationStory['primaryFormat'],
): string {
  if (e.action === 'sent' && before.some((p) => p.action === 'sent'))
    return 'Sent again';
  // Part 1a: the system's own line ("automatically" is in the label, so no actor after it).
  if (e.action === 'fileUnusable')
    return sentBackWords(e.unusableReason, format);
  return STEP_LABEL[e.action] ?? e.action;
}

const ACTOR_LABEL: Record<StatusEntry['actor'], string> = {
  person: 'by the person',
  moderator: 'by a moderator',
  system: 'automatically',
};

/** Entries that record a change without moving the story (they carry its state as it was). */
const HISTORY_ONLY = ['fileReplaced', 'pictureReplaced', 'wordsChanged'];

/** The newest entry that moved the story: what put it in its state. */
const currentAction = (story: ModerationStory): string | null =>
  [...story.statusLog].reverse().find((e) => !HISTORY_ONLY.includes(e.action))
    ?.action ?? null;

/** What the page says the story is now, from its newest entry that moved it (the moderation list's labels). */
function statusLabel(story: ModerationStory, waits: boolean): string {
  if (waits) return stateLabel('processing', null);
  if (story.status === 'editing' && !story.submittedAt) {
    return stateLabel('draft', null);
  }
  return stateLabel(story.status, currentAction(story));
}

/**
 * /moderation/{id} (M3 task 3.2; M3 plan PR 6): one story in any state the moderators'
 * list shows (drafts never sent for Admins only), or a published one, for Moderators and up
 * (api-admin checks it too, M3 plan concern C2). The story shows as the public would see it,
 * through the story page's own parts, with the player's speed menu on; then what the moderator
 * can do with it (approve, send back or reject a waiting story; hide a published one; show a
 * taken-down one again, send it back or reject it; approve a rejected one, send it back or
 * put it back in the waiting list; nothing for one being edited;
 * Admins can also delete it in any state) and its history, with moderators' notes.
 */
export function ModerationReview({
  id,
  apiAdminUrl,
}: {
  id: string;
  apiAdminUrl?: string;
}) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl} min="Moderator">
      {(client) => <Review id={id} client={client} />}
    </AdminAccess>
  );
}

/** What failed, when the story can't be shown. */
const LOAD_FAILED = 'The story couldn’t be loaded.';

function Review({ id, client }: { id: string; client: ApiUser }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [notice, setNotice] = useState<ReviewNotice>(null);
  // The story changed since the page read it: the page stays as it is until the moderator reloads.
  const [stale, setStale] = useState(false);
  // What the story waits for before it can be approved, as the last check said.
  const [wait, setWait] = useState<Wait>(null);
  // Its file was processed since the page opened: the player comes with a reload.
  const [processed, setProcessed] = useState(false);
  // Its AI check, as the last check said: a rating can land while the page is open.
  const [aiCheck, setAiCheck] = useState<ModerationStory['aiCheck']>();
  const aiSwitch = useAiSwitch(client);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const load = useRef(0);

  const reload = useCallback(() => {
    const mine = ++load.current;
    client
      .get<ModerationStory>(`/v1/moderation/stories/${encodeURIComponent(id)}`)
      .then(
        ({ data, reference }) => {
          if (load.current !== mine) return;
          setStale(false);
          setWait(data?.approvalWait ?? null);
          setAiCheck(data?.aiCheck);
          setProcessed(false);
          setLoaded(
            data
              ? { status: 'ready', story: data }
              : {
                  status: 'failed',
                  message: moderationProblem(
                    emptyAnswer(reference),
                    LOAD_FAILED,
                  ),
                },
          );
        },
        (err: unknown) => {
          if (load.current !== mine) return;
          setLoaded(
            err instanceof ApiUserProblem && err.status === 404
              ? { status: 'gone' }
              : {
                  status: 'failed',
                  message: moderationProblem(err, LOAD_FAILED),
                },
          );
        },
      );
  }, [client, id]);

  useEffect(() => reload(), [reload]);

  // Part 1a: while the page is open, check now and then (and whenever the tab is back in view)
  // whether the story changed; if it was sent back automatically or changed meanwhile, the page
  // says so and its decisions are disabled until the moderator reloads it. It never replaces
  // itself, so a note being typed stays in its box. Only what it says of the story's wait follows
  // each check, also once the story has changed, and its AI check.
  const shown = loaded.status === 'ready' ? loaded.story : null;
  const recheckNow = useRef<() => Promise<void>>(() => Promise.resolve());
  const look = useCallback(() => recheckNow.current(), []);
  useEffect(() => {
    if (!shown) return;
    let stopped = false;
    // One read at a time, whoever asks (the timer, the tab coming back, the AI check's card): the
    // others wait for the same answer.
    let reading: Promise<void> | null = null;
    const read = () =>
      client
        .get<ModerationStory>(
          `/v1/moderation/stories/${encodeURIComponent(id)}`,
        )
        .then(
          ({ data }) => {
            if (stopped || !data) return;
            setWait(data.approvalWait ?? null);
            setAiCheck(data.aiCheck);
            setProcessed(data.media[0]?.processing === 'ready');
            if (data.version !== shown.version || data.status !== shown.status)
              setStale(true);
          },
          (err: unknown) => {
            if (!stopped && err instanceof ApiUserProblem && err.status === 404)
              reload();
          },
        );
    const recheck = async () => {
      if (document.visibilityState !== 'visible') return;
      reading ??= read().finally(() => {
        reading = null;
      });
      await reading;
    };
    recheckNow.current = recheck;
    const timer = setInterval(recheck, RECHECK_MS);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [client, id, shown, reload]);

  // Move to the notice, so a moderator (and a screen reader) learns what happened at once.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  /** After a decision, or a refusal because the story moved on: say so and read it again. */
  const settled = useCallback(
    (next: ReviewNotice) => {
      setStale(false);
      setNotice(next);
      reload();
    },
    [reload],
  );

  const noticeLine = notice && (
    <Notice
      kind={notice.tone === 'done' ? 'success' : 'info'}
      as="p"
      ref={noticeRef}
      tabIndex={-1}
      role="status"
      className="mx-auto mb-6 max-w-measure outline-none"
      data-review-notice={notice.tone}
    >
      <strong>{notice.text}</strong>
    </Notice>
  );

  if (loaded.status === 'loading') {
    return (
      <>
        {noticeLine}
        <Text tone="quiet">Loading the story…</Text>
      </>
    );
  }
  if (loaded.status === 'gone') {
    return (
      <>
        {noticeLine}
        <Card asChild className="p-6">
          <p data-review-gone="">
            This story isn’t here any more. It may have been deleted.{' '}
            <TextLink href="/moderation" touch>
              Back to the list
            </TextLink>
          </p>
        </Card>
      </>
    );
  }
  if (loaded.status === 'failed') {
    return (
      <>
        {noticeLine}
        <Notice kind="danger" as="p" role="alert" data-moderation-error="">
          {loaded.message}
        </Notice>
      </>
    );
  }
  const { story } = loaded;
  return (
    <>
      {noticeLine}
      {stale && (
        <Notice
          kind="warning"
          role="status"
          className="mx-auto mb-6 max-w-measure"
          data-review-stale=""
        >
          <Text weight="bold" className="mb-3">
            This story changed while you had it open.
          </Text>
          <Button
            variant="outline"
            wrap
            onClick={() => {
              setStale(false);
              setNotice(null);
              reload();
            }}
          >
            Reload to see it
          </Button>
        </Notice>
      )}
      <Heading
        as="p"
        size="eyebrow"
        className="mx-auto mb-8 max-w-measure"
        data-review-status={story.status}
        // Read out when the wait ends, as a moderator typing a note doesn’t see the warning go.
        role="status"
      >
        {statusLabel(story, !!wait)}
      </Heading>
      <Sender
        key={`${story.id} ${story.senderEmailBlocked} ${story.senderIpBlocked}`}
        story={story}
        client={client}
      />
      <ReviewSharing story={story} />
      <WaitNote story={story} wait={wait} />
      <MediaNote story={story} wait={wait} processed={processed} />
      <StoryArticle
        story={story}
        speedMenu
        transcript={story.transcript}
        dateLine={
          story.submittedAt ? (
            <>
              Sent for review{' '}
              <time dateTime={story.submittedAt}>
                {sentAt(story.submittedAt)}
              </time>
            </>
          ) : (
            'Never sent for review'
          )
        }
        after={
          <>
            <AiCheckCard
              key={story.id}
              story={story}
              check={aiCheck}
              offered={!!aiSwitch?.ratesSubmittedStories}
              client={client}
              look={look}
            />
            <Decisions
              key={story.reviewTag}
              story={story}
              client={client}
              stale={stale}
              onSettled={settled}
            />
            <History entries={story.statusLog} format={story.primaryFormat} />
          </>
        }
      />
    </>
  );
}

/**
 * Whether the story waits for the very file the page has no player for: its one notice then says
 * both.
 */
const waitsForPlayer = (story: ModerationStory, wait: Wait) =>
  !!wait &&
  waitsForFile(wait) &&
  story.media.length > 0 &&
  !['ready', 'failed'].includes(story.media[0].processing ?? 'processing');

/** That the story can't be approved yet, with the list's own reason. */
function WaitNote({ story, wait }: { story: ModerationStory; wait: Wait }) {
  if (!wait) return null;
  // MediaNote says that file couldn't be processed.
  const failed = waitsForFile(wait) && story.media[0]?.processing === 'failed';
  return (
    <Notice
      kind="warning"
      as="p"
      className="mx-auto mb-6 max-w-measure"
      data-review-wait={wait.code}
    >
      <strong>This story can’t be approved yet.</strong>
      {!failed && ` ${waitWords(story, wait).sentence}`}
      {waitsForPlayer(story, wait) &&
        ` Reload the page in a few minutes to ${story.media[0].format === 'audio' ? 'listen to' : 'watch'} it.`}
    </Notice>
  );
}

/** Why there is no player yet: the file is still being processed, or couldn't be. */
function MediaNote({
  story,
  wait,
  processed,
}: {
  story: ModerationStory;
  wait: Wait;
  processed: boolean;
}) {
  const media = story.media[0];
  if (!media || media.processing === 'ready' || waitsForPlayer(story, wait))
    return null;
  // Processed since: that changed the story, so the page's notice offers the reload.
  if (processed) return null;
  const what = media.format === 'audio' ? 'audio file' : 'video';
  return (
    <Notice
      kind={media.processing === 'failed' ? 'danger' : 'info'}
      as="p"
      className="mx-auto mb-6 max-w-measure"
      data-media-note={media.processing ?? 'processing'}
    >
      {media.processing === 'failed'
        ? `This ${what} couldn’t be processed, so it can’t be played.`
        : `This ${what} is still being processed. Reload the page in a few minutes to watch it.`}
    </Notice>
  );
}

/** The story's status log, oldest first, with moderators' notes to the person. */
function History({
  entries,
  format,
}: {
  entries: StatusEntry[];
  format: ModerationStory['primaryFormat'];
}) {
  return (
    <section
      aria-labelledby="history-heading"
      className="mx-auto mt-12 w-full max-w-measure min-w-0"
    >
      <Heading level={2} id="history-heading" className="mb-4">
        History
      </Heading>
      <ol className="space-y-4" data-history="">
        {entries.map((e, i) => (
          <li
            key={`${e.at}-${i}`}
            className="border-l-[3px] border-border pl-4"
            data-history-entry={e.action}
          >
            <p>
              <strong>{stepLabel(e, entries.slice(0, i), format)}</strong>
              {e.action !== 'fileUnusable' &&
                (e.actor === 'moderator' && e.staffEmail ? (
                  <>
                    {' '}
                    by{' '}
                    <span
                      className="[overflow-wrap:anywhere]"
                      data-staff-email={e.staffEmail}
                    >
                      {e.staffEmail}
                    </span>
                  </>
                ) : (
                  <> {ACTOR_LABEL[e.actor]}</>
                ))}
            </p>
            <Text size="small" tone="quiet">
              <time dateTime={e.at}>{sentAt(e.at)}</time>
            </Text>
            {e.comment && (
              <div className="mt-2">
                <Text size="small" weight="bold">
                  {e.action === 'hiddenByModerator'
                    ? 'Why it was taken down'
                    : 'Note to the person'}
                </Text>
                <Text
                  as="blockquote"
                  tone="quiet"
                  italic
                  className="whitespace-pre-line"
                >
                  {e.comment}
                </Text>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
