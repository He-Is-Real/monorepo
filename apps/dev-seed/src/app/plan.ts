import { RefusedError } from './config';
import type { Dataset, StoryFixture, StoryStatus } from './dataset/types';
import {
  type BunnyMedia,
  CLIPS,
  DEFAULT_AUDIO_THUMBNAIL,
  IMAGES,
  imagePath,
  storyPicturePath,
} from './media';
import type { StaffAccount } from './staff';

/** The schema's limits (libs/database/schema/schema-0*.surql), checked before anything is written. */
export const LIMITS = {
  titleMax: 140,
  bodyMax: 10_000, // a story's text, written or not
  bodyMinSubmitted: 200, // once sent (pending, approved)
  themesMax: 5, // the default themesMax: every seeded story can be submitted
  themeNameMax: 40,
} as const;

const SUBMITTED: StoryStatus[] = ['pending', 'approved', 'editing'];
/** A made-up Bunny video id, clearly no real one (StoryFixture.media.placeholder). */
const PLACEHOLDER = /^00000000-0000-0000-0000-[0-9a-f]{12}$/;
const SEED_ID = /^seed_[a-z0-9_]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One entry of a story's status log on the way to its final status, as the person or a
 * moderator would add it: who (`actor`), when (`at`) and the moderator's note to the person.
 */
export interface Step {
  /** The status log action (Story states, Joel 2026-11-11). */
  action: 'sent' | 'editStarted' | 'approved' | 'rejected' | 'changesRequested';
  actor: 'person' | 'moderator';
  /** The moderator's feedback to the author (a changes request's or rejection's comment). */
  comment?: string;
  at: Date;
}

/** The variables the seed script binds (seed.ts). No secrets, no SurrealQL text. */
export interface SeedVars {
  people: string[];
  /** Clerk user ids of dev's test accounts, marked trusted submitters. */
  testAccounts: string[];
  /** Plan 4e: Clerk user ids of dev's test accounts put back to never having agreed. */
  newcomerAccounts: string[];
  /** Dev's staff test accounts (staff.ts): the only test addresses left on the staff list. */
  staff: StaffAccount[];
  moderator: string;
  /** The made-up email on the moderator's entries (example.com: test data only). */
  staffEmail: string;
  categories: { id: string; name: string }[];
  themes: {
    id: string;
    name: string;
    category: string;
    highlighted: boolean;
  }[];
  stories: {
    id: string;
    /** user:<id> */
    submitter: string;
    /** The draft as its author creates it: its content. */
    draft: Record<string, unknown>;
    /**
     * Its uploads: each a storyFile row of its own (a story points only at its own rows):
     * its key (the Bunny video id, a placeholder's made-up id, or the picture's path) and fields.
     */
    media?: { key: string; row: Record<string, unknown> };
    image?: { key: string; row: Record<string, unknown> };
    steps: Step[];
    /** Approved stories: their approved entry's publishedAt (browse order). */
    publishedAt?: Date;
    /**
     * Block list: what its "sent" entries were sent with, made up so Admins see
     * both on dev: an example.com email for its submitter and a documentation address
     * (192.0.2.0/24, RFC 5737).
     */
    sender: { email: string; ip: string };
  }[];
}

const HOUR_MS = 60 * 60 * 1000;
/** Past the longest upload link (fn::upload::longest_link: 10 hours, MA4 D), with an hour to spare. */
const UPLOADED_BEFORE_MS = 11 * HOUR_MS;

/**
 * The status log from draft to a story's final status, an hour apart, the last one at `end`
 * (an approved story's: its publish date).
 */
export function stepsFor(story: StoryFixture, end: Date): Step[] {
  const reviews = story.reviews ?? [];
  const steps: Omit<Step, 'at'>[] = [];
  if (story.status === 'draft') return [];
  steps.push({ action: 'sent', actor: 'person' });
  for (const review of reviews) {
    const decision = {
      approve: 'approved',
      reject: 'rejected',
      request_changes: 'changesRequested',
    } as const;
    steps.push(
      compact({
        action: decision[review.decision],
        actor: 'moderator' as const,
        comment: review.feedback,
      }),
    );
    // After a request for changes, the author resubmits before the next decision.
    if (
      review.decision === 'request_changes' &&
      review !== reviews[reviews.length - 1]
    ) {
      steps.push({ action: 'sent', actor: 'person' });
    }
  }
  // Edit: taken down by its owner, from pending or published.
  if (story.status === 'editing')
    steps.push({ action: 'editStarted', actor: 'person' });
  return steps.map((step, i) => ({
    ...step,
    at: new Date(end.getTime() - (steps.length - 1 - i) * HOUR_MS),
  }));
}

/**
 * Everything wrong with the dataset (and the uploads it needs), or an empty list. The private set's
 * problems are logged, so a message holds story ids, clip and image ids and the rule's own words,
 * never another value from the dataset.
 */
export function datasetProblems(data: Dataset, media: BunnyMedia): string[] {
  const problems = [...peopleProblems(data), ...taxonomyProblems(data)];
  const themeKeys = new Set(data.themes.map((t) => t.key));
  const people = new Set(data.people);
  const ids = new Set<string>();
  const slugs = new Set<string>();
  /** Each storyFile row's story: a clip's or picture's upload, or a placeholder id. */
  const files = new Map<string, string>();

  data.stories.forEach((s, i) => {
    const found: string[] = [];
    const idFits = SEED_ID.test(s.id);
    if (!idFits) found.push('ids start with seed_');
    if (ids.has(s.id)) found.push('duplicate id');
    if (slugs.has(s.slug)) found.push('duplicate slug');
    ids.add(s.id);
    slugs.add(s.slug);
    found.push(
      ...storyFieldProblems(s, people, themeKeys),
      ...storyTextProblems(s, media),
      ...storyPublishingProblems(s),
      ...storyReviewProblems(s),
      ...storyUploadProblems(s, media, files),
    );
    const name = idFits ? s.id : `story ${i + 1}`;
    for (const m of found) problems.push(`${name}: ${m}`);
  });
  return problems;
}

/** The moderator, the submitters and the test accounts. */
function peopleProblems(data: Dataset): string[] {
  const problems: string[] = [];
  if (new Set(data.people).has(data.moderator))
    problems.push('the moderator is also a submitter');
  [...data.people, data.moderator].forEach((id, i) => {
    if (!SEED_ID.test(id))
      problems.push(`person ${i + 1}: ids start with seed_`);
  });
  data.newcomerAccounts.forEach((clerk, i) => {
    if (data.testAccounts.includes(clerk))
      problems.push(
        `newcomer account ${i + 1}: a newcomer account can't also have agreed`,
      );
  });
  return problems;
}

/** The categories and themes: ULID ids, name lengths and each theme's category. */
function taxonomyProblems(data: Dataset): string[] {
  const problems: string[] = [];
  const categoryKeys = new Set(['other', ...data.categories.map((c) => c.key)]);
  const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
  for (const [what, list] of [
    ['category', data.categories],
    ['theme', data.themes],
  ] as const) {
    list.forEach((t, i) => {
      if (!ULID.test(t.id))
        problems.push(`${what} ${i + 1}: its id isn't a ULID`);
      if (t.name.length === 0 || t.name.length > LIMITS.themeNameMax)
        problems.push(`${what} ${i + 1}: name length`);
    });
  }
  data.themes.forEach((t, i) => {
    if (!categoryKeys.has(t.category))
      problems.push(`theme ${i + 1}: unknown category`);
  });
  return problems;
}

/** A story's submitter, title and themes against the schema's limits. */
function storyFieldProblems(
  s: StoryFixture,
  people: Set<string>,
  themeKeys: Set<string>,
): string[] {
  const found: string[] = [];
  if (!people.has(s.submitter)) found.push('unknown submitter');
  if (s.title.length === 0 || s.title.length > LIMITS.titleMax)
    found.push('title length');
  if (s.themes.length > LIMITS.themesMax) found.push('more than 5 themes');
  if (s.status !== 'draft' && s.themes.length === 0)
    found.push('a submitted story needs a theme (themesMin)');
  if (s.themes.some((t) => !themeKeys.has(t))) found.push('unknown theme');
  if (new Set(s.themes).size !== s.themes.length) found.push('a theme twice');
  return found;
}

/** A story's text, or its video or audio, for its format and status. */
function storyTextProblems(s: StoryFixture, media: BunnyMedia): string[] {
  const found: string[] = [];
  if ((s.body?.length ?? 0) > LIMITS.bodyMax)
    found.push('body over 10,000 characters');
  found.push(
    ...(s.format === 'written' ? writtenProblems(s) : clipProblems(s, media)),
  );
  return found;
}

/** A written story's text. */
function writtenProblems(s: StoryFixture): string[] {
  const found: string[] = [];
  const body = s.body?.trim() ?? '';
  if (body.length === 0) found.push('a written story needs its text');
  if (SUBMITTED.includes(s.status) && body.length < LIMITS.bodyMinSubmitted)
    found.push('a submitted written story needs at least 200 characters');
  if (s.media) found.push('a written story has no video or audio');
  return found;
}

/** A video or audio story's clip: there once submitted, and of the story's own kind. */
function clipProblems(s: StoryFixture, media: BunnyMedia): string[] {
  if (!s.media)
    return s.status === 'draft'
      ? []
      : [`a ${s.format} story needs its ${s.format} once submitted`];
  const kind = media.clips[s.media.clip]?.kind;
  return kind && kind !== s.format ? [`${s.media.clip} isn't ${s.format}`] : [];
}

/** Publishing: only approved stories, with every upload processed and a publish date. */
function storyPublishingProblems(s: StoryFixture): string[] {
  const found: string[] = [];
  // Approval needs every upload processed.
  if (s.status === 'approved') {
    if (s.media && s.media.processing !== 'ready')
      found.push("approved, but its media isn't ready");
    if (s.image && s.image.processing !== 'ready')
      found.push("approved, but its image isn't ready");
    if (s.publishedDaysAgo === undefined || s.publishedDaysAgo < 0)
      found.push('approved needs publishedDaysAgo');
  } else if (s.publishedDaysAgo !== undefined) {
    found.push('only approved stories are published');
  }
  return found;
}

/** The moderators' reviews, against the story's final status. */
function storyReviewProblems(s: StoryFixture): string[] {
  const found: string[] = [];
  const reviews = s.reviews ?? [];
  const last = reviews[reviews.length - 1]?.decision;
  const expected: Partial<Record<StoryStatus, string | undefined>> = {
    approved: 'approve',
    rejected: 'reject',
    sent_back: 'request_changes',
  };
  if (s.status in expected && last !== expected[s.status]) {
    found.push(`a ${s.status} story's last review is ${expected[s.status]}`);
  }
  if (['draft', 'pending'].includes(s.status) && reviews.length > 0) {
    found.push(`a ${s.status} story has no reviews here`);
  }
  // Edit is pressed on a story waiting for review or published.
  if (s.status === 'editing' && last !== undefined && last !== 'approve') {
    found.push('an editing story was taken down while pending or published');
  }
  if (reviews.slice(0, -1).some((r) => r.decision !== 'request_changes')) {
    found.push('only a request for changes comes before the last review');
  }
  for (const r of reviews) {
    if (
      (r.decision === 'reject' || r.decision === 'request_changes') &&
      !r.feedback
    ) {
      found.push(`${r.decision} needs pastoral feedback`);
    }
  }
  return found;
}

/**
 * A story's uploads: uploaded once (upload.ts), and each storyFile row belonging to one story.
 * `files` collects every row's owner across the stories checked so far.
 */
function storyUploadProblems(
  s: StoryFixture,
  media: BunnyMedia,
  files: Map<string, string>,
): string[] {
  const found: string[] = [];
  // Every upload a story uses (past its draft) must have been uploaded once (upload.ts).
  if (s.media && !media.clips[s.media.clip])
    found.push(`${s.media.clip} hasn't been uploaded (bunny-media.json)`);
  if (s.image && !media.images[s.image.file])
    found.push(`${s.image.file} hasn't been uploaded (bunny-media.json)`);

  // A story points only at its own storyFile rows, so each upload belongs to one story;
  // another story with the same clip uses a placeholder of its own, and is never public.
  // A picture may be shared: each story gets its own copy (pictures.ts).
  const placeholder = s.media?.placeholder;
  found.push(...placeholderProblems(s, placeholder));
  const key = placeholder ?? (s.media && `clip ${s.media.clip}`);
  if (key && files.has(key))
    found.push(
      `its ${placeholder ? 'placeholder' : 'clip'} is already ${files.get(key)}'s`,
    );
  else if (key) files.set(key, s.id);
  return found;
}

/** A story with no video of its own at Bunny, only a made-up id. */
function placeholderProblems(s: StoryFixture, placeholder?: string): string[] {
  if (placeholder === undefined) return [];
  const found: string[] = [];
  if (!PLACEHOLDER.test(placeholder))
    found.push("its placeholder isn't 00000000-0000-0000-0000-<12 hex>");
  if (s.status === 'approved') found.push('a placeholder file is never public');
  if (s.media?.captions)
    found.push('a placeholder has no video at Bunny for its captions');
  return found;
}

/** Refuses a dataset with a problem (its own, or its uploads'), naming each one. */
export function checkDataset(data: Dataset, media: BunnyMedia): void {
  const problems = datasetProblems(data, media);
  if (problems.length > 0)
    throw new RefusedError(
      `The dev dataset has problems:\n  ${problems.join('\n  ')}`,
    );
}

/** The variables for the seed script. Refuses a dataset with a problem. */
export function buildVars(
  data: Dataset,
  media: BunnyMedia,
  { now = new Date(), staff = [] }: { now?: Date; staff?: StaffAccount[] } = {},
): SeedVars {
  checkDataset(data, media);
  return {
    people: data.people,
    // The staff accounts too: signed up, and agreed to the latest texts, so no terms step.
    testAccounts: [...data.testAccounts, ...staff.map((s) => s.clerkUserId)],
    newcomerAccounts: data.newcomerAccounts,
    staff,
    moderator: data.moderator,
    staffEmail: `${data.moderator.replace(/^seed_/, '')}.test@example.com`,
    categories: data.categories.map(({ id, name }) => ({ id, name })),
    themes: data.themes.map((t) => ({
      id: t.id,
      name: t.name,
      category:
        data.categories.find((c) => c.key === t.category)?.id ?? 'other',
      highlighted: t.highlighted === true,
    })),
    stories: data.stories.map((s, i) => {
      const publishedAt =
        s.publishedDaysAgo === undefined
          ? undefined
          : new Date(now.getTime() - s.publishedDaysAgo * DAY_MS);
      return {
        id: s.id,
        submitter: s.submitter,
        draft: compact({
          slug: s.slug,
          title: s.title,
          body: s.body,
          bylineName: s.bylineName,
          primaryFormat: s.format,
          themeRefs: s.themes.map(
            (key) => data.themes.find((t) => t.key === key)?.id,
          ),
        }),
        media: s.media
          ? mediaFile(
              s.media.clip,
              media,
              s.media.processing,
              s.media.placeholder,
              s.media.transcript,
              s.media.captions,
              now,
            )
          : undefined,
        image: s.image
          ? imageFile(s.id, s.image.file, media, s.image.processing, now)
          : undefined,
        steps: stepsFor(s, publishedAt ?? now),
        publishedAt,
        sender: {
          email: `${s.submitter.replace(/^seed_/, '')}.test@example.com`,
          ip: `192.0.2.${(i % 254) + 1}`,
        },
      };
    }),
  };
}

/**
 * A processed file was uploaded a while ago: a moderator can't approve a story while its file's
 * upload link lasts (REQ-MOD-088), which it would for a file uploaded at the reset. The database
 * works out its wait from this time when the row is made.
 */
const uploadedAt = (processing: string | undefined, now: Date) =>
  processing === 'ready'
    ? new Date(now.getTime() - UPLOADED_BEFORE_MS)
    : undefined;

/**
 * A clip's storyFile row: what processing would have recorded for it. With a placeholder
 * (a story never public): a row of its own under that made-up id, with the clip's facts only once
 * processed, and its thumbnail's path under that id (nothing is there at Bunny).
 */
function mediaFile(
  clip: string,
  media: BunnyMedia,
  processing?: string,
  placeholder?: string,
  transcript?: NonNullable<StoryFixture['media']>['transcript'],
  captions?: NonNullable<StoryFixture['media']>['captions'],
  now = new Date(),
) {
  const uploaded = media.clips[clip];
  if (!uploaded) throw new Error(`${clip} hasn't been uploaded`);
  const { kind } = uploaded;
  const facts = placeholder === undefined || processing !== undefined;
  const key = placeholder ?? uploaded.videoId;
  const thumbnail = uploaded.thumbnailPath?.split('/').pop();
  return {
    key,
    row: compact({
      format: kind,
      contentType: kind === 'video' ? 'video/mp4' : 'audio/mpeg',
      // The files' own types and sizes aren't recorded; nothing reads them for dev-seed's rows.
      sizeBytes: 1,
      storyVersion: 1,
      at: uploadedAt(processing, now),
      ...(facts
        ? {
            thumbnailPath:
              placeholder === undefined
                ? uploaded.thumbnailPath
                : thumbnail && `${key}/${thumbnail}`,
            width: uploaded.width,
            height: uploaded.height,
            lengthSeconds: uploaded.durationSeconds,
          }
        : {}),
      processing,
      // Written as the result writer would after transcription (dev-seed is a system user).
      transcript,
      captions,
    }),
  };
}

/** A picture's storyFile row: its path, where the reset copies it (pictures.ts), is the key. */
function imageFile(
  story: string,
  file: string,
  media: BunnyMedia,
  processing: string | undefined,
  now: Date,
) {
  const uploaded = media.images[file];
  if (!uploaded) throw new Error(`${file} hasn't been uploaded`);
  return {
    key: storyPicturePath(story, file),
    row: compact({
      format: 'image',
      contentType: 'image/webp',
      sizeBytes: 1,
      storyVersion: 1,
      at: uploadedAt(processing, now),
      width: uploaded.width,
      height: uploaded.height,
      processing,
    }),
  };
}

/** Drops undefined keys: an absent field is NONE in SurrealDB, while null would be NULL. */
export function compact<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as T;
}

/**
 * Stand-in uploads for tests: what upload.ts would record, from the media spec's own sizes.
 * Never used against dev (the seed reads bunny-media.json there).
 */
export function fakeUploads(): BunnyMedia {
  return {
    libraryId: 'test-library',
    clips: Object.fromEntries(
      Object.entries(CLIPS).map(([id, c]) => [
        id,
        compact({
          kind: c.kind,
          videoId: `test-video-${id}`,
          // Audio: the site's default thumbnail, a custom upload (upload.ts).
          thumbnailPath:
            c.kind === 'video'
              ? `test-video-${id}/thumbnail.jpg`
              : `test-video-${id}/thumbnail_0a1b2c3d.jpg`,
          width: 'width' in c ? c.width : DEFAULT_AUDIO_THUMBNAIL.width,
          height: 'height' in c ? c.height : DEFAULT_AUDIO_THUMBNAIL.height,
          durationSeconds: c.durationSeconds,
        }),
      ]),
    ),
    images: Object.fromEntries(
      Object.entries(IMAGES).map(([id, i]) => [
        id,
        { path: imagePath(id), width: i.width, height: i.height },
      ]),
    ),
  };
}
