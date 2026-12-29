import {
  cn,
  Notice,
  Tag,
  Text,
  textLinkVariants,
  textVariants,
} from '@heisreal/web-ui';
import { pictureName } from './image-panel';
import { unusableWords } from './media-file';
import { OwnMediaPreview } from './own-media';
import type {
  MyStory,
  StoryFormat,
  StoryPicture,
  ThemeCategory,
} from './share-api';
import { BODY_LABEL, NOUN, type Step, titleStep } from './share-steps';
import { storedPicture } from './story-picture';
import { mediaName } from './upload-panel';
import type { Draft } from './use-draft';

/**
 * The answers on "Review and submit", each with its link back to the step that changes it, and
 * whether the story's files are attached.
 */
export function ReviewSummary({
  draft,
  owner,
  themes,
  own,
  onEdit,
}: {
  draft: Draft;
  /** The signed-in person's Clerk user id: whose kept file names this tab shows. */
  owner: string;
  themes: ThemeCategory[];
  /**
   * The story as api-user has it now: the picture (M2 plan PR 10) and the person's own video or
   * audio, signed for them once Bunny has processed it (M3 plan PR 2). Null while it's read.
   */
  own: MyStory | null;
  onEdit: (step: Step) => void;
}) {
  const f = draft.fields;
  const picture = own?.image ?? null;
  const themeNames = f.themeIds
    .flatMap((id) => themes.flatMap((c) => c.themes).filter((t) => t.id === id))
    .map((t) => t.name);
  const row = (
    label: string,
    value: React.ReactNode,
    edit: Step,
    empty = false,
  ) => (
    <SummaryRow
      label={label}
      value={value}
      action={empty ? 'Add' : 'Change'}
      onAction={() => onEdit(edit)}
    />
  );
  const body = f.body.trim();
  return (
    <dl className="border-t border-border">
      {row(
        'Title',
        <span id="review-title">{f.title}</span>,
        titleStep(draft.format),
      )}
      {row('Name shown', f.bylineName.trim() || 'Anonymous', 'details')}
      {draft.format !== 'written' &&
        row(
          BODY_LABEL,
          body ? (
            <span className="whitespace-pre-wrap">{body}</span>
          ) : (
            none('None added (optional)')
          ),
          'details',
          !body,
        )}
      {row(
        'Themes',
        themeNames.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" data-review-themes="">
            {themeNames.map((name) => (
              <li key={name} className="max-w-full">
                <Tag>{name}</Tag>
              </li>
            ))}
          </ul>
        ) : (
          none('None chosen', true)
        ),
        'details',
        themeNames.length === 0,
      )}
      {draft.format === 'written'
        ? row(
            BODY_LABEL,
            // Scrolls inside itself, so Tab reaches it and the arrow keys scroll it (WCAG 2.1.1).
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a named scrolling region, as ScrollBox
            <section
              aria-label={BODY_LABEL}
              tabIndex={0}
              className="max-h-64 overflow-y-auto whitespace-pre-wrap"
            >
              {f.body}
            </section>,
            'write',
          )
        : row(
            `Your ${NOUN[draft.format]}`,
            <MediaAnswer
              draft={draft}
              owner={owner}
              own={own}
              onEdit={onEdit}
            />,
            'write',
          )}
      {picture &&
        row(
          draft.format === 'video' ? 'Thumbnail' : 'Picture',
          <PictureAnswer
            picture={picture}
            format={draft.format}
            name={
              draft.draftId
                ? pictureName(owner, draft.draftId, picture.path)
                : null
            }
            onEdit={onEdit}
          />,
          'write',
        )}
    </dl>
  );
}

// An empty optional answer is grey; an empty required one (Themes) is in the warning colour,
// since submit asks for it.
const none = (words: string, required = false) => (
  <span
    className={textVariants({
      size: 'inherit',
      tone: required ? 'warning' : 'quiet',
    })}
  >
    {words}
  </span>
);

/**
 * "Attached" only with evidence the file arrived (Codex, PR 228): this tab finished uploading it,
 * or Bunny has it (processing starts only once it's there). Otherwise only submit can tell (it
 * asks Bunny), so it isn't confirmed; nothing is said while the story is still being read.
 */
function mediaState(
  mediaFile: string | null,
  own: MyStory | null,
): 'done' | 'failed' | 'unconfirmed' | null {
  const media = own?.media[0];
  if (media?.processing === 'failed') return 'failed';
  if (
    mediaFile ||
    media?.processing === 'ready' ||
    media?.processing === 'processing'
  )
    return 'done';
  return own ? 'unconfirmed' : null;
}

/** A video or audio story's file: attached, still with the video host, or not confirmed. */
function MediaAnswer({
  draft,
  owner,
  own,
  onEdit,
}: {
  draft: Draft;
  owner: string;
  own: MyStory | null;
  onEdit: (step: Step) => void;
}) {
  // The attached file's name, as this tab knows it (never stored at the server).
  const mediaFile = draft.draftId ? mediaName(owner, draft.draftId) : null;
  const state = mediaState(mediaFile, own);
  const noun = NOUN[draft.format];
  return (
    <>
      {state === 'done' &&
        (own && !own.media[0]?.playbackUrl ? (
          // Still with the video host: one calm line.
          <Uploaded
            name={mediaFile}
            format={draft.format === 'video' ? 'video' : 'audio'}
          />
        ) : (
          // Ready: the player, as before; or the story is still being read.
          <>
            {own && <OwnMediaPreview story={own} />}
            <Attached
              kind={draft.format === 'video' ? 'Video' : 'Audio file'}
              name={mediaFile}
              first={!own}
            />
          </>
        ))}
      {(state === 'failed' || state === 'unconfirmed') && (
        <NotAttached
          action="Go to your upload"
          onAction={() => onEdit('write')}
        >
          {state === 'failed'
            ? own?.unusableReason === 'too_long'
              ? unusableWords(
                  draft.format === 'audio' ? 'recording' : 'video',
                  'too_long',
                )
              : `We couldn’t read that ${noun} file. Please upload it again, or try another file.`
            : `Your ${noun} may not have finished uploading. We’ll check when you submit.`}
        </NotAttached>
      )}
    </>
  );
}

/** The story's picture (a video's thumbnail), and whether it's attached. */
function PictureAnswer({
  picture,
  format,
  name,
  onEdit,
}: {
  picture: StoryPicture;
  format: StoryFormat;
  /** The picture's file name, as this tab knows it (never stored at the server). */
  name: string | null;
  onEdit: (step: Step) => void;
}) {
  const word = format === 'video' ? 'thumbnail' : 'picture';
  return (
    <>
      <div
        data-review-picture=""
        className="w-30 overflow-hidden rounded-lg bg-surface"
        style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
      >
        {picture.url && (
          // A signed link, at a size already known.
          <img
            src={picture.url}
            alt={`Your ${word}`}
            width={picture.width}
            height={picture.height}
            className="block h-full w-full object-cover"
          />
        )}
      </div>
      {storedPicture(picture) === 'done' ? (
        <Attached
          kind={format === 'video' ? 'Thumbnail' : 'Picture'}
          name={name}
        />
      ) : (
        <NotAttached
          action="Go to your picture"
          onAction={() => onEdit('write')}
        >
          Your {word} hasn’t finished uploading.
        </NotAttached>
      )}
    </>
  );
}

/**
 * An attached file's confirmation on "Review and submit" (Joel, 2026-11-14): a tick and "Video
 * attached", with the file's name when this tab knows it (names are never stored at the server).
 */
function Attached({
  kind,
  name,
  first = false,
}: {
  kind: string;
  name: string | null;
  /** First in its row: no gap above, so it lines up with the row's label. */
  first?: boolean;
}) {
  return (
    <p
      data-attached=""
      className={`${first ? '' : 'mt-2'} flex items-start gap-2`}
    >
      <Tick />
      <span>
        <Text as="span" size="inherit" weight="bold">
          {kind} attached
        </Text>
        {name && (
          <Text
            as="span"
            size="small"
            tone="quiet"
            className="block [overflow-wrap:anywhere]"
          >
            {name}
          </Text>
        )}
      </span>
    </p>
  );
}

/**
 * One answer on "Review and submit" (Joel 2026-11-22; GOV.UK "Check answers"): label,
 * answer and its link on one line on wider screens, label and link above the answer on phones.
 * The link keeps a 44 px tap area that reaches past its line (negative margin), so its word lines
 * up with the label's first line instead of floating in the middle of the tap area. The link is
 * the row's second `dd`, as GOV.UK does, with its full name ("Change title", "Add your story").
 */
function SummaryRow({
  label,
  value,
  action,
  onAction,
}: {
  label: string;
  value: React.ReactNode;
  action: 'Change' | 'Add';
  onAction: () => void;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-b border-border py-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
      <Text as="dt" size="small" tone="quiet">
        {label}
      </Text>
      <dd className="col-span-2 row-start-2 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-2 sm:row-start-1">
        {value}
      </dd>
      <dd className="col-start-2 row-start-1 sm:col-start-3">
        <button
          type="button"
          className={cn(
            textLinkVariants({ kind: 'standalone' }),
            textVariants({ size: 'small' }),
            '-my-3 justify-end py-3',
          )}
          aria-label={`${action} ${label.toLowerCase()}`}
          onClick={onAction}
        >
          {action}
        </button>
      </dd>
    </div>
  );
}

/**
 * A video or audio file the host is still processing, on "Review and submit" (Joel
 * 2026-11-22): one status line, a tick, the file's name when this tab knows it, and that its
 * preview comes later. No empty player box.
 */
function Uploaded({
  name,
  format,
}: {
  name: string | null;
  format: 'video' | 'audio';
}) {
  return (
    <p data-media-status={format} className="flex items-start gap-2">
      <Tick />
      <span>
        {name && (
          <Text
            as="span"
            size="inherit"
            weight="bold"
            className="block [overflow-wrap:anywhere]"
          >
            {name}
          </Text>
        )}
        <Text as="span" size="small" tone="quiet" className="block">
          Uploaded. Its preview will be ready later.
        </Text>
      </span>
    </p>
  );
}

function Tick() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="mt-0.5 size-5 shrink-0 fill-none stroke-brand stroke-[2.5] [stroke-linecap:round] [stroke-linejoin:round]"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="m7.5 12.5 3 3 6-6.5" />
    </svg>
  );
}

/**
 * On "Review and submit", a file not confirmed as attached (Codex, PR 228): no tick, what's
 * wrong or unknown (submit's own words), and the way back to the upload step.
 */
function NotAttached({
  action,
  onAction,
  children,
}: {
  action: string;
  onAction: () => void;
  children: React.ReactNode;
}) {
  return (
    <Notice kind="warning" as="p" data-not-attached="" className="mt-2">
      {children}{' '}
      <button
        type="button"
        className={textLinkVariants({ kind: 'standalone' })}
        onClick={onAction}
      >
        {action}
      </button>
    </Notice>
  );
}
