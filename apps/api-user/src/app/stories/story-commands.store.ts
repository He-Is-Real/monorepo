import { randomBytes } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import {
  DatabaseQueryError,
  type IdempotencyScope,
  requireWritten,
  retryOnConflict,
  runIdempotent,
  runQuery,
  STORY_STATUS,
  type SubmissionSettings,
  trimmedTextLength,
} from '@heisreal/database';
import { recordKey } from '@heisreal/http';
import { currentEvent } from '@heisreal/logging/event';
import type { SurrealQueryable } from 'surrealdb';
import {
  type CreateInput,
  slugFor,
  overLimit,
  slugSuffix,
  type StoryFields,
  textRequired,
  themesChanged,
} from './story-input';
import {
  commandProblem,
  lifecycleProblem,
  notSubmittable,
  StaleVersionException,
  storyLocked,
  submitProblem,
  themeCount,
  tooLong,
  tooShort,
  weeklyLimitReached,
} from './story-problems';
import { type StoryMine, StoryStore } from './stories.store';

export interface CommandResult {
  id: string;
  version: number;
}

/** How many random endings CreateDraftStory tries for a new story's address. */
const SLUG_ATTEMPTS = 3;
/** The database refused a new story's address: another story has it (the story_slug index). */
const isSlugClash = (err: unknown) =>
  err instanceof DatabaseQueryError && /index `story_slug`/.test(err.message);

/** Story states (Joel, 2026-11-11): only a story being edited can change or be sent. */
const EDITABLE = ['editing'];
/**
 * Edit: a story waiting for review, published or hidden is taken down to be edited.
 * A rejected story is final (it can only be deleted), and one being edited already needs nothing.
 */
const CAN_START_EDITING = ['pending', 'approved', 'hidden'];

/** The fields EditStory writes as they are (null removes the field). */
const PLAIN_FIELDS = ['title', 'body', 'bylineName'] as const;

/**
 * The person's commands on their own stories (CreateDraftStory, EditStory, SubmitStory, Edit,
 * DeleteStory), all in the person's own database session, so the database checks ownership,
 * the person's agreements ("agree first", plan 4e), the story's shape and text limits and the
 * weekly limit. One method per intent: each validates, lets the database check the story's
 * rules and writes in one transaction.
 */
export class StoryCommands {
  private readonly stories: StoryStore;

  constructor(private readonly person: SurrealQueryable) {
    this.stories = new StoryStore(person);
  }

  /**
   * CreateDraftStory, once per Idempotency-Key. Its address is the title with a random
   * ending; if that ever clashes with another story's (the `story_slug` unique index), it tries
   * again with a new ending (Joel 2026-11-12) rather than failing.
   */
  async create(
    input: CreateInput,
    idempotency: { scope: IdempotencyScope; requestHash: string },
  ): Promise<CommandResult> {
    storyOnEvent(undefined, input.title);
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await this.createOnce(input, idempotency);
        storyOnEvent(result.id);
        return result;
      } catch (err) {
        if (attempt < SLUG_ATTEMPTS && isSlugClash(err)) continue;
        throw err;
      }
    }
  }

  private async createOnce(
    input: CreateInput,
    idempotency: { scope: IdempotencyScope; requestHash: string },
  ): Promise<CommandResult> {
    try {
      const { response } = await runIdempotent(
        this.person,
        idempotency.scope,
        idempotency.requestHash,
        async () => {
          checkLimits(await this.stories.settings(), input);
          await this.checkThemes(input.themeIds);
          return {
            status: 201,
            statements: `LET $story = (CREATE ONLY type::record('story', rand::ulid()) CONTENT {
                submitter: $auth, slug: $slug, title: $title,
                body: $body, bylineName: $bylineName, primaryFormat: $format,
                themeRefs: $themes.map(|$t| type::record('theme', $t))
              } RETURN id, version);
              IF $story = NONE { THROW 'story_cmd:not_written' };
              LET $result = { id: $story.id, version: $story.version };`,
            vars: {
              slug: slugFor(input.title, randomBytes(4).toString('hex')),
              title: input.title,
              body: input.body ?? undefined,
              bylineName: input.bylineName ?? undefined,
              format: input.primaryFormat,
              themes: input.themeIds ?? [],
            },
          };
        },
      );
      return { id: recordKey(response.id), version: response.version ?? 1 };
    } catch (err) {
      throw commandProblem(err);
    }
  }

  /** EditStory: a JSON Merge Patch on the editable fields, at version `ifMatch`. */
  async edit(
    id: string,
    ifMatch: number,
    patch: StoryFields,
  ): Promise<CommandResult> {
    storyOnEvent(id, patch.title);
    try {
      return await retryOnConflict(
        async () => {
          const current = await this.stories.read(id);
          if (!current) throw new NotFoundException();
          if (typeof patch.title !== 'string') storyOnEvent(id, current.title);
          if (current.version !== ifMatch) throw new StaleVersionException();
          if (!EDITABLE.includes(current.status)) throw storyLocked();
          if (
            current.primaryFormat === 'written' &&
            'body' in patch &&
            !trimmedTextLength(patch.body ?? '')
          ) {
            textRequired();
          }
          // An edit over the text maximum is refused only if it makes it longer, so a draft over
          // a newly lowered maximum can be trimmed (Joel, 2026-10-30); submitting needs them all.
          // The number of themes is checked at submit only (themes plan v3).
          checkLimits(await this.stories.settings(), patch, current);
          await this.checkThemes(patch.themeIds);
          const { sets, vars } = editSets(patch, current);
          const results = await runQuery(
            this.person,
            `BEGIN TRANSACTION;
           LET $s = (SELECT version, ${STORY_STATUS} AS status
             FROM type::record('story', $id) WHERE submitter = $auth)[0];
           IF $s = NONE { THROW 'story_cmd:not_found' };
           IF $s.version != $version { THROW 'story_cmd:stale_version' };
           IF $s.status != 'editing' { THROW 'story_cmd:locked' };
           LET $u = (UPDATE ONLY type::record('story', $id) SET ${sets.join(', ')} RETURN id, version);
           IF $u = NONE { THROW 'story_cmd:not_written' };
           $u;
           COMMIT TRANSACTION;`,
            { ...vars, id, version: ifMatch },
          );
          const row = requireWritten<{ id: string; version: number }>(
            results[results.length - 2],
            'story',
          );
          return { id: recordKey(row.id), version: row.version };
        },
        { record: `story:${id}` },
      );
    } catch (err) {
      throw commandProblem(err);
    }
  }

  /**
   * SubmitStory: editing → pending (a `sent` status entry, which moves the
   * story's pointer and version), once per Idempotency-Key, at `ifMatch`.
   * `checkMedia`: a video or audio story's file checks (uploads.ts), run with the others.
   * `shareVersion` (plan 4e): the version of the social media sharing consent ticked at the end
   * of the upload, recorded on the story in the submission's own write, with its
   * Idempotency-Key, so the two commit together or neither does, and a replay records nothing
   * again. It must still be the latest (409 `agreement_version_changed`, nothing submitted).
   * Without it the story's choice is left as it is: it can't be taken back. `senderIp`: the IP
   * address it was sent from, kept on the sent entry (block list); `senderEmail`: the
   * sign-in's verified email it was sent with, kept there too; neither is part of the
   * request's hash, so a retry from another address replays. Answers the story's version after
   * both writes, and `replayed` when this key's request had already been answered.
   */
  async submit(
    id: string,
    ifMatch: number,
    idempotency: {
      scope: IdempotencyScope;
      requestHash: string;
      /** No attempt starts after it (`PersonContext.deadline`): the media check waits on Bunny. */
      deadline?: number;
    },
    checkMedia?: () => Promise<void>,
    shareVersion?: number,
    senderIp?: string,
    senderEmail?: string,
  ): Promise<CommandResult & { replayed: boolean }> {
    storyOnEvent(id);
    try {
      const { response, replayed } = await runIdempotent(
        this.person,
        idempotency.scope,
        idempotency.requestHash,
        async () => {
          const current = await this.stories.read(id);
          if (!current) throw new NotFoundException();
          storyOnEvent(id, current.title);
          if (current.version !== ifMatch) throw new StaleVersionException();
          if (!EDITABLE.includes(current.status)) throw notSubmittable();
          checkSubmittable(current, await this.stories.settings());
          if (!current.submittedAt) {
            const availableAt = await this.stories.nextSubmissionAt();
            if (availableAt) throw weeklyLimitReached(availableAt);
          }
          await checkMedia?.();
          return {
            status: 200,
            statements: submitStatements(shareVersion !== undefined),
            vars: {
              id,
              version: ifMatch,
              ...(shareVersion === undefined ? {} : { shareVersion }),
              ...(senderIp === undefined ? {} : { senderIp }),
              ...(senderEmail === undefined ? {} : { senderEmail }),
            },
          };
        },
        { deadline: idempotency.deadline },
      );
      return {
        id: recordKey(response.id),
        version: response.version ?? 1,
        replayed,
      };
    } catch (err) {
      throw await submitProblem(err, this.stories);
    }
  }

  /**
   * Edit at `ifMatch` (Joel, 2026-11-11): a story waiting for review, published or
   * hidden is taken down to be edited (an editStarted status entry). It leaves the site at once
   * (gone from public reads on the next request); its hearts, first publication date and
   * address are kept, and it goes back on only after a moderator approves it again. No agreement
   * needed, and nothing in it changes.
   */
  async startEditing(
    id: string,
    ifMatch: number,
  ): Promise<CommandResult & { video: string | null }> {
    storyOnEvent(id);
    try {
      return await retryOnConflict(
        async () => {
          const results = await runQuery(
            this.person,
            `BEGIN TRANSACTION;
           LET $s = (SELECT version, ${STORY_STATUS} AS status
             FROM type::record('story', $id) WHERE submitter = $auth)[0];
           IF $s = NONE { THROW 'story_cmd:not_found' };
           IF $s.version != $version { THROW 'story_cmd:stale_version' };
           IF $s.status NOT IN $from { THROW 'story_cmd:not_editable' };
           LET $e = (CREATE ONLY storyStatusLog CONTENT {
             story: type::record('story', $id), action: 'editStarted' } RETURN id);
           IF $e = NONE { THROW 'story_cmd:not_written' };
           LET $u = (SELECT id, version, title,
               IF mediaFile != NONE { <string> record::id(mediaFile) } AS video
             FROM ONLY type::record('story', $id));
           $u;
           COMMIT TRANSACTION;`,
            { id, version: ifMatch, from: CAN_START_EDITING },
          );
          const row = requireWritten<{
            id: string;
            version: number;
            title?: string;
            video?: string | null;
          }>(results[results.length - 2], 'story');
          storyOnEvent(id, row.title);
          return {
            id: recordKey(row.id),
            version: row.version,
            video: row.video ?? null,
          };
        },
        { record: `story:${id}` },
      );
    } catch (err) {
      throw lifecycleProblem(err);
    }
  }

  /**
   * DeleteStory at `ifMatch` (Joel 2026-11-11): the person's own story in any state, straight
   * away, gone with its status log, others' hearts and its storyFile rows, transcripts and
   * captions included (story_erasure_cascade; TC19). Answers the Bunny videos api-user made for it
   * (its video and audio storyFile rows, read before they go), for the caller to delete at Bunny
   * once this has committed, with its picture folder. The delete itself queues that folder too
   * (story_picture_folder), for housekeeping's final pass after late uploads and as the backup.
   */
  async delete(id: string, ifMatch: number): Promise<{ videos: string[] }> {
    storyOnEvent(id);
    try {
      return await retryOnConflict(
        async () => {
          const results = await runQuery(
            this.person,
            `BEGIN TRANSACTION;
           LET $s = (SELECT version, ${STORY_STATUS} AS status
             FROM type::record('story', $id) WHERE submitter = $auth)[0];
           IF $s = NONE { THROW 'story_cmd:not_found' };
           IF $s.version != $version { THROW 'story_cmd:stale_version' };
           LET $videos = (SELECT VALUE record::id(id) FROM storyFile
             WHERE story = type::record('story', $id) AND format != 'image');
           LET $gone = (DELETE type::record('story', $id) RETURN BEFORE);
           IF array::len($gone) = 0 { THROW 'story_cmd:not_written' };
           { videos: $videos, title: $gone[0].title };
           COMMIT TRANSACTION;`,
            { id, version: ifMatch },
          );
          const gone = results[results.length - 2] as
            { videos?: string[]; title?: string } | undefined;
          storyOnEvent(id, gone?.title);
          return { videos: gone?.videos ?? [] };
        },
        { record: `story:${id}` },
      );
    } catch (err) {
      throw lifecycleProblem(err);
    }
  }

  /** Every theme chosen still exists, else `400` `themes_changed`. */
  private async checkThemes(ids: string[] | undefined) {
    if (!ids?.length) return;
    const [found] = (await runQuery(
      this.person,
      `SELECT VALUE id FROM $themes.map(|$t| type::record('theme', $t)) WHERE id != NONE`,
      { themes: ids },
    )) as [unknown[]];
    if (found.length !== ids.length) throw themesChanged();
  }
}

/** EditStory's SET clauses for `patch`, and the values they name. */
function editSets(
  patch: StoryFields,
  current: StoryMine,
): { sets: string[]; vars: Record<string, unknown> } {
  const sets: string[] = [];
  const vars: Record<string, unknown> = {};
  for (const field of PLAIN_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    sets.push(value === null ? `${field} = NONE` : `${field} = $${field}`);
    if (value !== null) vars[field] = value;
  }
  // Joel, 2026-11-12: the address follows the title only until the story is first
  // approved; after that it never changes, so shared links keep working.
  if (patch.title !== undefined && !current.approvedAt) {
    sets.push('slug = $slug');
    vars['slug'] = slugFor(patch.title, slugSuffix(current.slug));
  }
  if (patch.themeIds) {
    sets.push("themeRefs = $themes.map(|$t| type::record('theme', $t))");
    vars['themes'] = patch.themeIds;
  }
  // The image (M2 plan PR 10): only removed here. A removed picture's row is detached, and
  // housekeeping deletes its file later. Only RequestUpload puts one on.
  if (patch.image === null) sets.push('image = NONE');
  // An empty patch still makes a version step (nothing else to do).
  if (!sets.length) sets.push('title = title');
  return { sets, vars };
}

/** The settings' maximums on what a command writes; the database checks them too. */
function checkLimits(
  set: SubmissionSettings,
  f: StoryFields,
  current?: { body: string | null },
) {
  const errors: { pointer: string; message: string }[] = [];
  const was = { body: [...(current?.body ?? '')].length };
  if (typeof f.body === 'string') {
    const len = [...f.body].length;
    if (len > set.storyTextMax && len > was.body) {
      errors.push({
        pointer: '/body',
        message: `at most ${set.storyTextMax} characters`,
      });
    }
  }
  if (errors.length) overLimit(errors);
}

/**
 * Submitting needs every limit in force now, minimums and maximums, whatever the
 * limits were when the draft was started (Joel, 2026-10-30: no grandfathering).
 * Its themes: all still there (an admin may have deleted one since), and from
 * themesMin to themesMax of them (themes plan v3: checked here only).
 */
function checkSubmittable(
  current: StoryMine & { themeRefCount: number },
  set: SubmissionSettings,
) {
  if (current.themes.length !== current.themeRefCount) {
    throw themesChanged();
  }
  if (
    current.themes.length < set.themesMin ||
    current.themes.length > set.themesMax
  ) {
    throw themeCount(set);
  }
  if ([...(current.body ?? '')].length > set.storyTextMax) {
    throw tooLong(set.storyTextMax);
  }
  if (
    current.primaryFormat === 'written' &&
    trimmedTextLength(current.body) < set.storyTextMin
  ) {
    throw tooShort(set.storyTextMin);
  }
}

/**
 * SubmitStory's write: the sent entry and, with `share`, the sharing consent ticked at the end
 * of the upload. The sharing pointer moves only to a new version: writing the one the story
 * already has would move its time (the database refuses that).
 */
function submitStatements(share: boolean): string {
  const sharing = share
    ? `LET $share = type::record('socialMediaSharingConsent', $shareVersion);
                 IF $share != fn::legal::latest('socialMediaSharingConsent') {
                   THROW 'agreement_version_changed: a newer version was saved since the page showed this one';
                 };
                 LET $sharing = IF $s.socialMediaSharingConsent = $share { {} } ELSE {
                   { socialMediaSharingConsent: $share,
                     socialMediaSharingConsentAgreedAt: time::now() } };
              IF $sharing != {} {
                LET $w = (UPDATE ONLY type::record('story', $id) MERGE $sharing RETURN id);
                IF $w = NONE { THROW 'story_cmd:not_written' };
              };`
    : '';
  return `LET $s = (SELECT version, socialMediaSharingConsent
                FROM type::record('story', $id) WHERE submitter = $auth)[0];
              IF $s = NONE { THROW 'story_cmd:not_found' };
              IF $s.version != $version { THROW 'story_cmd:stale_version' };
              ${sharing}
              LET $e = (CREATE ONLY storyStatusLog CONTENT {
                story: type::record('story', $id), action: 'sent',
                senderIp: $senderIp, senderEmail: $senderEmail } RETURN id);
              IF $e = NONE { THROW 'story_cmd:not_written' };
              LET $u = (SELECT id, version FROM ONLY type::record('story', $id));
              LET $result = { id: $u.id, version: $u.version };`;
}

/**
 * The story this request is about, on its wide event (LGG-3, Joel 2026-12-02): its id, and its
 * title in plain whenever this request already has it in hand (never hashed, never an extra
 * read). Without a title the id alone is enough.
 */
function storyOnEvent(id: string | undefined, title?: string | null): void {
  currentEvent()?.set({ story: { id, title: title ?? undefined } });
}
