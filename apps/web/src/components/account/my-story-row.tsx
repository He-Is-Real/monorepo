'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import {
  type FileLimits,
  type UnusableReason,
  unusableWords,
} from '@/components/share/media-file';
import { VersionText } from '@/components/legal/version-text';
import { previewHref } from '@/components/share/own-media';
import {
  Button,
  Card,
  Confirm,
  DangerZone,
  Heading,
  Notice,
  StatusBadge,
  type StatusTone,
  Text,
} from '@heisreal/web-ui';
import { type Agreement } from '@/lib/api-user';
import { shortDate } from '@/lib/legal-text';

/** The contract's `StoryMine`, the parts the profile shows. */
export interface MyStoryRow {
  id: string;
  version: number;
  slug: string;
  status: string;
  title: string;
  primaryFormat: 'video' | 'audio' | 'written';
  themes: { id: string; name: string }[];
  /** The moderator's note while sent back for changes or rejected ("What our team said"). */
  rejectionFeedback: string | null;
  /** Hidden by a moderator: "Taken down by our team". */
  takenDown?: boolean;
  /** When it was first sent for review; null for a story never sent (a "Draft"). */
  submittedAt?: string | null;
  createdAt: string;
  /**
   * When the nightly clean-up deletes it (api-user's rule; never recomputed here): a draft or a
   * story being edited after it was sent, if nobody touches it; a rejected story.
   */
  deletesAt?: string | null;
  /**
   * Plan 4e: the social media sharing consent ticked for this story at the end of its upload, or
   * null. It can't be withdrawn: deleting the story stops any future use.
   */
  socialMediaSharingConsent?: Agreement | null;
  /**
   * Part 1a: `unusable` while its video or audio file can't be used (api-user works it out from
   * the file: null again once a new one is on it).
   */
  mediaProblem?: 'unusable' | null;
  /**
   * Part 1a: which file couldn't be used (`recording` or `picture`), while the story is sent back:
   * by the system for that file, or by a moderator with that file still on it (RM3).
   */
  unusableFile?: 'recording' | 'picture' | null;
  /** Why it couldn't be used, while `unusableFile` says which file it was. */
  unusableReason?: UnusableReason;
}

/**
 * What the owner sees of each state (Story states, Joel 2026-11-11). A story being edited is a
 * "Draft" if it was never sent, "Sent back" while a moderator's note is on it, and "Being edited"
 * once its owner took it down with Edit. A hidden story shows as it is; one a moderator
 * took down says so. Part 1a: a story whose file can't be used "Needs a new file", then, once the
 * system sent it back for that and a new file is in, "Ready to send again".
 */
type Label =
  | 'draft'
  | 'needs_file'
  | 'ready_again'
  | 'sent_back'
  | 'editing'
  | 'pending'
  | 'approved'
  | 'hidden'
  | 'taken_down'
  | 'rejected';
/** Each label's words and badge colour, by meaning (Joel, 20 November 2026). */
const LABEL: Record<Label, { label: string; tone: StatusTone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  needs_file: { label: 'Needs a new file', tone: 'brand' },
  ready_again: { label: 'Ready to send again', tone: 'brand' },
  sent_back: { label: 'Sent back', tone: 'brand' },
  editing: { label: 'Being edited', tone: 'neutral' },
  pending: { label: 'Waiting for review', tone: 'brand' },
  approved: { label: 'Published', tone: 'success' },
  hidden: { label: 'Not on the site right now', tone: 'warning' },
  taken_down: { label: 'Taken down by our team', tone: 'warning' },
  rejected: { label: 'Not accepted', tone: 'danger' },
};
function labelOf(story: MyStoryRow): Label {
  if (story.status === 'editing') {
    if (story.mediaProblem === 'unusable') return 'needs_file';
    if (story.unusableFile) return 'ready_again';
    if (!story.submittedAt) return 'draft';
    return story.rejectionFeedback ? 'sent_back' : 'editing';
  }
  if (story.status === 'hidden' && story.takenDown) return 'taken_down';
  return story.status as Label;
}
/** api-user's own rule (story-store.ts): Edit takes these down to edit. */
const CAN_START_EDITING = ['pending', 'approved', 'hidden'];

const FORMAT = { video: 'Video', audio: 'Audio', written: 'Written' };
const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/London',
});
/** The day a story goes, as the UK sees it (where the site and its nightly clean-up run). */
const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/London',
});

/** What the person can do to a story from its row. */
export type Command = 'edit' | 'delete';

/** One story: its state, what our team said, when it goes, and what the person can do. */
export function StoryRow({
  story,
  limits,
  onCommand,
}: {
  story: MyStoryRow;
  /** The person's own upload limits, when the page has them. */
  limits: FileLimits | null;
  onCommand: (command: Command) => Promise<React.ReactNode>;
}) {
  const onSite = story.status === 'approved';
  const shared = story.socialMediaSharingConsent;
  const [confirm, setConfirm] = useState<Command | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<React.ReactNode>(null);
  const label = labelOf(story);
  const status = LABEL[label] ?? {
    label: story.status,
    tone: 'neutral' as const,
  };
  const titleId = `story-${story.id}`;
  const what = label === 'draft' ? 'draft' : 'story';

  const go = async (command: Command) => {
    setBusy(true);
    setError(null);
    const problem = await onCommand(command);
    setBusy(false);
    setConfirm(null);
    setError(problem);
  };

  const meta = [
    DATE.format(new Date(story.createdAt)),
    FORMAT[story.primaryFormat] ?? story.primaryFormat,
    story.themes.map((t) => t.name).join(', '),
  ].filter(Boolean);

  return (
    <Card asChild className="p-5 sm:p-6">
      <li data-submission={label} aria-labelledby={titleId}>
        <div className="mb-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <Heading
            level={2}
            size="sub"
            id={titleId}
            className="min-w-0 flex-1 [overflow-wrap:anywhere]"
          >
            {story.title}
          </Heading>
          <StatusBadge data-status="" tone={status.tone}>
            {status.label}
          </StatusBadge>
        </div>
        <Text
          size="small"
          tone="quiet"
          className="mb-3 [overflow-wrap:anywhere]"
        >
          {meta.join(' · ')}
        </Text>
        {story.rejectionFeedback && (
          <Notice
            kind="info"
            data-feedback=""
            className="mb-4"
            title="What our team said"
          >
            <Text className="whitespace-pre-line">
              {story.rejectionFeedback}
            </Text>
          </Notice>
        )}
        {story.deletesAt && (
          <DeleteDateNote label={label} deletesAt={story.deletesAt} />
        )}
        <StateNote story={story} label={label} limits={limits} />
        {shared && (
          <div className="mb-3">
            <Text data-shared-on-social="" size="small" tone="quiet">
              You allowed us to share it on social media (on{' '}
              {shortDate(shared.agreedAt)}).
            </Text>
            <VersionText
              document="social-media-sharing-consent"
              version={shared.version}
              summary={`Read what you agreed to (version ${shared.version})`}
              className="mt-2"
            />
          </div>
        )}
        {shared === null && story.submittedAt && (
          <Text
            data-not-shared-on-social=""
            size="small"
            tone="quiet"
            className="mb-3"
          >
            You haven’t allowed us to share it on social media.
          </Text>
        )}

        <StoryActions
          story={story}
          label={label}
          titleId={titleId}
          confirmingEdit={confirm === 'edit'}
          busy={busy}
          onAskEdit={() => setConfirm('edit')}
          onCancelEdit={() => setConfirm(null)}
          onCommand={go}
        />
        <DangerZone
          className="mt-4"
          open={confirm === 'delete'}
          onOpenChange={(open) => setConfirm(open ? 'delete' : null)}
          actionProps={{ 'aria-describedby': titleId }}
          confirmProps={{ 'data-confirm': 'delete' }}
          question={`Delete this ${what} for good?`}
          detail={
            <p>
              Its text and any video or audio go too
              {onSite ? ', and it comes off the site' : ''}. This can’t be
              undone.
            </p>
          }
          confirmLabel={busy ? 'Deleting…' : `Delete ${what}`}
          busy={busy}
          onConfirm={() => void go('delete')}
        />
        {error && (
          <Text role="alert" size="small" tone="danger" className="mt-3">
            {error}
          </Text>
        )}
      </li>
    </Card>
  );
}

/** Labels of a story being edited: the nightly clean-up deletes it if nobody touches it. */
const UNTOUCHED_EDIT: Label[] = [
  'sent_back',
  'editing',
  'needs_file',
  'ready_again',
];

/** When the nightly clean-up deletes the story, in the words for its state. */
function DeleteDateNote({
  label,
  deletesAt,
}: {
  label: Label;
  deletesAt: string;
}) {
  const day = LONG_DATE.format(new Date(deletesAt));
  if (label === 'draft')
    return (
      <Text data-draft-expiry="" size="small" tone="quiet" className="mb-3">
        If you don’t change this draft, we’ll delete it after {day}.
      </Text>
    );
  if (UNTOUCHED_EDIT.includes(label))
    return (
      <Text data-draft-expiry="" size="small" tone="quiet" className="mb-3">
        If you don’t change this story, we’ll delete it after {day}.
      </Text>
    );
  if (label === 'rejected')
    return (
      <Text data-draft-expiry="" size="small" tone="quiet" className="mb-3">
        We’ll delete this story after {day}. To keep our team’s note, download
        your data before then.
      </Text>
    );
  return null;
}

/** The recording or video of a story, by its format. */
function mediaOf(story: MyStoryRow): 'recording' | 'video' {
  return story.primaryFormat === 'audio' ? 'recording' : 'video';
}

/** What the story's state means for its owner, for the states that need a word. */
function StateNote({
  story,
  label,
  limits,
}: {
  story: MyStoryRow;
  label: Label;
  limits: FileLimits | null;
}) {
  switch (label) {
    case 'editing':
      return (
        <Text size="small" tone="quiet" className="mb-3">
          It isn’t on the site or waiting for review. Send it again when you’re
          ready, and our team will look at it.
        </Text>
      );
    case 'needs_file':
      return (
        <Text data-media-problem="" className="mb-3">
          {unusableWords(
            story,
            story.primaryFormat === 'audio' ? 'audio' : 'video',
            limits,
          )}
        </Text>
      );
    case 'ready_again':
      return (
        <Text data-media-problem="replaced" className="mb-3">
          Thanks, your new file is in. Send it when you’re ready.
        </Text>
      );
    case 'hidden':
      return (
        <Text size="small" tone="quiet" className="mb-3">
          {story.primaryFormat === 'written'
            ? 'It isn’t on the site right now. You can edit it or delete it.'
            : `We’re fixing your ${mediaOf(story)}. It will be back by itself.`}
        </Text>
      );
    default:
      return null;
  }
}

/** The words on the button that opens a story being edited in the share flow. */
function continueLabel(story: MyStoryRow, label: Label): string {
  if (label === 'draft') return 'Continue';
  if (label === 'needs_file')
    return story.unusableFile === 'picture'
      ? 'Upload your recording again'
      : 'Upload another file';
  if (label === 'ready_again') return 'Send again';
  return 'Continue editing';
}

/** Continue, Preview or View, and Edit (asking first when Edit takes a published story down). */
function StoryActions({
  story,
  label,
  titleId,
  confirmingEdit,
  busy,
  onAskEdit,
  onCancelEdit,
  onCommand,
}: {
  story: MyStoryRow;
  label: Label;
  titleId: string;
  confirmingEdit: boolean;
  busy: boolean;
  onAskEdit: () => void;
  onCancelEdit: () => void;
  onCommand: (command: Command) => Promise<void>;
}) {
  const onSite = story.status === 'approved';
  const editButton = useRef<HTMLButtonElement>(null);

  if (confirmingEdit)
    return (
      <Confirm
        data-confirm="edit"
        question="Edit this story?"
        confirmLabel={busy ? 'Opening…' : 'Edit story'}
        busy={busy}
        returnFocus={editButton}
        onConfirm={() => void onCommand('edit')}
        onCancel={onCancelEdit}
      >
        <p>
          It comes off the site straight away, and goes back on once our team
          has approved it again.
        </p>
      </Confirm>
    );
  return (
    <div className="flex flex-wrap gap-3">
      {story.status === 'editing' && (
        <Button asChild wrap>
          <Link
            href={`/share?draft=${encodeURIComponent(story.id)}`}
            aria-describedby={titleId}
          >
            {continueLabel(story, label)}
          </Link>
        </Button>
      )}
      {onSite ? (
        <Button asChild variant="outline" wrap>
          <Link
            href={`/stories/${encodeURIComponent(story.slug)}`}
            aria-describedby={titleId}
          >
            View
          </Link>
        </Button>
      ) : (
        <Button asChild variant="outline" wrap>
          <Link href={previewHref(story.id)} aria-describedby={titleId}>
            Preview
          </Link>
        </Button>
      )}
      {CAN_START_EDITING.includes(story.status) && (
        <Button
          ref={editButton}
          variant="outline"
          wrap
          aria-describedby={titleId}
          disabled={busy}
          // A published story leaves the site on pressing Edit, so it asks first; one
          // waiting for review or already off the site opens straight away.
          onClick={() => (onSite ? onAskEdit() : onCommand('edit'))}
        >
          Edit
        </Button>
      )}
    </div>
  );
}
