import { Inject, Injectable } from '@nestjs/common';
import { retryOnConflict, runQuery, SURREAL } from '@heisreal/database';
import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import { STORY_FILTERS_LET, storyFiltersWhere } from '@heisreal/story-filters';
import type { RecordId, Surreal } from 'surrealdb';
import {
  type Decision,
  decisionProblem,
  type Reviewed,
  reviewTag,
} from './decisions';
import type { HeldRefusal, StoryFiles } from './story-media';

/**
 * The moderators' list (Joel 2026-11-14): every story that is not public, one state
 * at a time. Moderators see waiting for review (`pending`), waiting but not approvable yet
 * (`processing`, see HELD_LET), being edited (`editing` after it was
 * sent: sent back, or its owner pressed Edit), taken down (`hidden`, by a moderator or by the
 * site) and rejected; Admins also see drafts never sent (`draft`: `editing` with no status entry),
 * "visibility of users who might be preparing spam or other malicious activities".
 */
export const LIST_STATES = [
  'pending',
  'processing',
  'editing',
  'hidden',
  'rejected',
  'draft',
] as const;
export type ListState = (typeof LIST_STATES)[number];

/**
 * The list's orders. `oldest` (the default, the old queue's) and `newest` by when the
 * story entered its state; `changed` by when the story last changed, newest first. Each breaks
 * ties by the row's id, the same way round, so paging never repeats or skips a row.
 */
export const SORTS = ['oldest', 'newest', 'changed'] as const;
export type Sort = (typeof SORTS)[number];

/** What each row shows of the story: no words beyond the title, no files, no submitter. */
const LIST_FIELDS = (
  s: string,
) => `${s}.title AS title, ${s}.primaryFormat AS primaryFormat,
    ${s}.updatedAt AS updatedAt,
    ${s}.themeRefs.map(|$t| { id: record::id($t), name: $t.name }) AS themes`;

/**
 * The filters a row must pass (Joel 2026-11-19): browse's own
 * theme and format filter (libs/story-filters: stacked themes and one format, `$themes` and `$format`, after
 * `STORY_FILTERS_LET`), and the title containing `$q`, ignoring capitals. `s` names the story;
 * `format` false leaves the format filter out (the format counts).
 */
const FILTERS = (s: string, format = true) => `
    AND ${storyFiltersWhere(s, { format })}
    AND ($q = NONE OR string::lowercase(${s}title) CONTAINS string::lowercase($q))`;

/**
 * What a person must look at on a story waiting for review or taken off the site by the system
 * (read from its status entry; `s`: the story, or its content), the first that applies:
 * - `ours` (Part 1a): its file's check gave up on our side and the nightly retries are used up, or
 *   its job went unanswered after its last evening's resend (fn::media::our_problem): "a problem on
 *   our side".
 * - `transcript_unavailable` (TC22 B): a story waiting for review whose video or audio file's
 *   transcript couldn't be made, by the approval's own test (fn::story::transcript_state), so the
 *   list and the approval agree on it; whatever else the story waits for.
 */
const MEDIA_PROBLEM = (
  s: string,
) => `IF ${s}.mediaFile != NONE AND fn::story::keeps_media_jobs(${s}) {
      LET $p = fn::media::our_problem(${s}.mediaFile);
      IF $p.ours OR $p.unanswered { 'ours' }
      ELSE IF status = 'pending' AND fn::story::transcript_state(${s}) = 'unavailable' {
        'transcript_unavailable'
      }
    }`;

/**
 * The waiting stories a Moderator can't approve yet, by the approval's own rules
 * (fn::story::approval_problem, fn::story::approval_wait), which are the `processing` list and not
 * in `pending`: `$held`, each status entry's id with the refusal its approval would get (`wait`:
 * the upload link's, which has a time, else the files' processing, else the transcript). A story a person must act on
 * (MEDIA_PROBLEM) stays in `pending`: waiting longer doesn't help it. A story with no file has
 * nothing to wait for, so it is never judged. Worked out once per request, from each story's content
 * read once: through its link, the rules read it again for every field. `$act` has its own IF:
 * after an AND it would be worked out for every story.
 */
const HELD_LET = `
  LET $now = time::now();
  LET $held = (SELECT * FROM (SELECT id, {
      LET $s = story.*;
      LET $wait = fn::story::approval_wait($s, $now);
      LET $why = IF $wait != NONE { $wait } ELSE { fn::story::approval_problem($s) };
      LET $act = IF $why != NONE { ${MEDIA_PROBLEM('$s')} };
      IF $act = NONE { $why }
    } AS wait
    FROM storyStatusLog WITH INDEX storyStatusLog_queue
    WHERE status = 'pending' AND story.currentStatus = id
      AND (story.mediaFile != NONE OR story.image != NONE)) WHERE wait != NONE);
  LET $heldIds = $held.map(|$h| $h.id);`;

/** A logged state's rows: the status entries the stories point at (their current state). */
const LOGGED_WHERE = `status = $status AND story.currentStatus = id
    AND ($wantHeld = NONE OR (id INSIDE $heldIds) = $wantHeld)`;

/** What LOGGED_WHERE binds: `processing` and `pending` share the waiting stories between them. */
const loggedState = (state: ListState) => ({
  status: state === 'processing' ? 'pending' : state,
  wantHeld:
    state === 'processing' ? true : state === 'pending' ? false : undefined,
});

/**
 * Where the page starts after the cursor, and the order, by sort: `t` is the sort's time, `id`
 * the row's own id (the tiebreak).
 */
function paging(sort: Sort, t: string) {
  const [cmp, dir] = sort === 'oldest' ? ['>', 'ASC'] : ['<', 'DESC'];
  return {
    after: `AND ($c = NONE OR ${t} ${cmp} $c OR (${t} = $c AND id ${cmp} $cid))`,
    order: `ORDER BY ${sort === 'changed' ? 'updatedAt' : 'since'} ${dir}, key ${dir}`,
  };
}

/**
 * A logged state: the status entries the story points at (its current state), on the status
 * log's (status, at) index (storyStatusLog_queue): `oldest` is the old queue's order. An old
 * entry of a story that has moved on is skipped. The page is picked first and only its own rows are
 * then read in full: what a row shows costs several reads. After HELD_LET; bind loggedState, the
 * filters, `$after` = [time, entry id] or NONE, `$take`.
 */
function listLoggedSql(sort: Sort): string {
  const p = paging(sort, sort === 'changed' ? 'story.updatedAt' : 'at');
  return `
  ${STORY_FILTERS_LET}
  LET $c = IF $after != NONE { <datetime> $after[0] };
  LET $cid = IF $after != NONE { type::record('storyStatusLog', $after[1]) };
  LET $page = (SELECT id, record::id(id) AS key, at AS since, story.updatedAt AS updatedAt
    FROM storyStatusLog WITH INDEX storyStatusLog_queue
    WHERE ${LOGGED_WHERE} ${FILTERS('story.')}
      ${p.after}
    ${p.order} LIMIT $take).map(|$p| $p.id);
  SELECT record::id(id) AS key, record::id(story) AS id, action, at AS since,
    ${LIST_FIELDS('story')},
    {
      LET $story = story;
      array::max(SELECT VALUE at FROM storyStatusLog WITH INDEX storyStatusLog_story
        WHERE story = $story AND action = 'sent')
    } AS sentAt,
    -- A processing row has none (HELD_LET). Judged again here, a job whose time runs out meanwhile
    -- would give one.
    IF $wantHeld != true { ${MEDIA_PROBLEM('story')} } AS mediaProblem,
    IF $wantHeld = true { array::first(SELECT VALUE wait FROM $held WHERE id = $parent.id) } AS wait
  FROM $page ${p.order};`;
}

/** Drafts never sent (Admins only): no status entry; by when they were started. */
function listDraftsSql(sort: Sort): string {
  const p = paging(sort, sort === 'changed' ? 'updatedAt' : 'createdAt');
  return `
  ${STORY_FILTERS_LET}
  LET $c = IF $after != NONE { <datetime> $after[0] };
  LET $cid = IF $after != NONE { type::record('story', $after[1]) };
  SELECT record::id(id) AS key, record::id(id) AS id, createdAt AS since, ${LIST_FIELDS('$this')}
  FROM story
  WHERE currentStatus = NONE ${FILTERS('')}
    ${p.after}
  ${p.order} LIMIT $take;`;
}

/**
 * How many stories each state holds, whatever the filters (drafts only when `$drafts`,
 * for an Admin), and how many of the asked state's stories are in each format, with the search
 * and theme applied but not the format filter.
 */
const STATE_COUNTS_SQL = `
  {
    pending: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'pending' AND story.currentStatus = id AND id NOTINSIDE $heldIds),
    processing: array::len($held),
    editing: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'editing' AND story.currentStatus = id),
    hidden: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'hidden' AND story.currentStatus = id),
    rejected: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'rejected' AND story.currentStatus = id),
    draft: IF $drafts { array::len(SELECT VALUE id FROM story WHERE currentStatus = NONE) }
  };`;

/** The asked state's stories by format, filtered but for the format. */
function formatCountsSql(state: ListState): string {
  return state === 'draft'
    ? `SELECT primaryFormat AS format, count() AS n FROM story
         WHERE currentStatus = NONE ${FILTERS('', false)} GROUP BY format;`
    : `SELECT story.primaryFormat AS format, count() AS n
         FROM storyStatusLog WITH INDEX storyStatusLog_queue
         WHERE ${LOGGED_WHERE} ${FILTERS('story.', false)} GROUP BY format;`;
}

/**
 * One story under review (task 3.2): what the public would see, its files' processing state, the
 * transcript of the file it uses now (never the captions, REQ-TRN-021), and its status log with moderators' notes and, on a moderator's entry, the staff member's email
 * (Joel 2026-11-17); never an entry's user id (`by`). Of the person, beyond their byline,
 * only what an Admin gets: the email and IP address it was sent with (block list).
 */
const STORY_SQL = `
  LET $s = type::record('story', $id);
  SELECT record::id(id) AS id, version, fn::story::status_of($this) AS status, title,
    body, bylineName, primaryFormat,
    IF currentStatus != NONE { record::id(currentStatus) } AS entry,
    IF mediaFile != NONE { record::id(mediaFile) } AS mediaKey,
    IF image != NONE { record::id(image.file) } AS imageKey,
    themeRefs.map(|$t| { id: record::id($t), name: $t.name }) AS themes,
    IF mediaFile != NONE {
      [object::extend(mediaFile.{ format, thumbnailPath, width, height, processing },
        { videoId: record::id(mediaFile), durationSeconds: mediaFile.lengthSeconds })]
    } ELSE { [] } AS media,
    IF image != NONE {
      object::extend(image.file.{ width, height, processing },
        { path: record::id(image.file) })
    } AS image,
    IF mediaFile != NONE { mediaFile.transcript } AS transcript
  FROM $s;
  SELECT id, action, status, actor, comment, unusableReason, staffEmail, at,
    IF at > fn::story::sender_ips_expire_before() { senderIp } AS senderIp, senderEmail
  FROM storyStatusLog WITH INDEX storyStatusLog_story
    WHERE story = $s ORDER BY at ASC, id ASC;`;

/** Whether the sender's email and IP address are on the block list (Admins only). */
const BLOCKED_SQL = `RETURN {
  email: IF $email != NONE { record::exists(type::record('blockedEmail', $email)) } ELSE { false },
  ip: IF $ip != NONE { record::exists(type::record('blockedIp', $ip)) } ELSE { false }
};`;

export type Opt<T> = T | null | undefined;

export interface ListRow {
  key: string;
  id: string;
  action?: Opt<string>;
  since: string;
  sentAt?: Opt<string>;
  updatedAt: string;
  title: string;
  primaryFormat: string;
  themes: { id: string; name?: Opt<string> }[];
  mediaProblem?: Opt<string>;
  /** On a `processing` row: the database's refusal, `<code>: <words>` (decisions.ts, waitOf). */
  wait?: Opt<string>;
}

export interface StoryRow {
  id: string;
  version: number;
  status: string;
  entry?: Opt<string>;
  mediaKey?: Opt<string>;
  imageKey?: Opt<string>;
  title: string;
  body?: Opt<string>;
  bylineName?: Opt<string>;
  primaryFormat: string;
  themes: { id: string; name?: Opt<string> }[];
  media: {
    format: 'video' | 'audio';
    videoId: string;
    thumbnailPath?: Opt<string>;
    width?: Opt<number>;
    height?: Opt<number>;
    durationSeconds?: Opt<number>;
    processing?: Opt<string>;
  }[];
  image?: Opt<{
    path: string;
    width: number;
    height: number;
    processing?: Opt<string>;
  }>;
  transcript?: Opt<TranscriptParagraph[]>;
}

export interface EntryRow {
  action: string;
  status: string;
  actor: string;
  comment?: Opt<string>;
  /** On a fileUnusable entry: `unreadable`, `too_big` or `too_long`. */
  unusableReason?: Opt<string>;
  /** On a moderator's entry: the Moderator's or Admin's email. */
  staffEmail?: Opt<string>;
  at: string;
  /** The sent entry's sender IP address, if it is under 30 days old (block list). */
  senderIp?: Opt<string>;
  /** The sent entry's sender email (kept as long as the story). */
  senderEmail?: Opt<string>;
}

/**
 * One decision, in one transaction: refused unless the story still points at the status entry and
 * the files the moderator reviewed, then the entry, which the database checks and which
 * moves the story. Two moderators at once write the same fence (the story's owner's), so the second
 * conflicts at commit; its retry finds the story's entry changed: "already decided" when
 * another moderator's entry is the newest (the contract), else "changed" (412), the deciding
 * moderator's own earlier decision included, even the same one sent again. Answers
 * the story's version and what the next decision names. The table's permissions let api-admin
 * create only the six moderator actions; a refused create writes nothing and answers empty (no
 * error), so an empty answer is thrown as `moderation_cmd:not_written`: a fault in this service
 * (it only ever sends those six), so a plain 500, never one of the moderator's refusals.
 * `$checkedAt` (Approve and Show again): when the files were looked up at the video host. The
 * upload links must have ended by then, not only by now, or a file could be replaced between the
 * two, unless an Admin approves anyway (`$anyway`, MA4 D: they skip the upload cooldown). `$held`:
 * that look found a reason to refuse; thrown last, so the database's own refusals, which say more,
 * win.
 */
const DECIDE_SQL = `BEGIN TRANSACTION;
  LET $story = type::record('story', $id);
  LET $s = (SELECT currentStatus, currentStatus.actor AS actor, currentStatus.by AS decidedBy, mediaFile,
    image.file AS imageFile FROM ONLY $story);
  IF $s = NONE { THROW 'moderation_cmd:not_found' };
  IF $s.currentStatus != type::record('storyStatusLog', $entry) {
    IF $s.actor = 'moderator' AND $s.decidedBy != $by {
      THROW 'moderation_cmd:decided'
    };
    THROW 'moderation_cmd:changed';
  };
  IF $s.mediaFile != (IF $media != NONE { type::record('storyFile', $media) })
    OR $s.imageFile != (IF $image != NONE { type::record('storyFile', $image) }) {
    THROW 'moderation_cmd:changed';
  };
  LET $e = (CREATE ONLY type::record('storyStatusLog', rand::ulid()) CONTENT {
    story: $story, action: $action, by: $by, staffEmail: $staffEmail, comment: $comment,
    skippedMediaWait: $skip
  } RETURN id);
  IF $e = NONE { THROW 'moderation_cmd:not_written' };
  IF $checkedAt != NONE AND $anyway != true {
    LET $then = fn::story::approval_wait((SELECT * FROM ONLY $story), <datetime> $checkedAt);
    IF $then != NONE AND string::starts_with($then, 'media_recently_uploaded:') { THROW $then };
  };
  IF $held { THROW 'moderation_cmd:held' };
  SELECT version, record::id(currentStatus) AS entry,
    IF mediaFile != NONE { record::id(mediaFile) } AS media,
    IF image != NONE { record::id(image.file) } AS image, title
  FROM ONLY $story;
  COMMIT TRANSACTION;`;

interface Decided {
  version: number;
  entry: string;
  media?: string | null;
  image?: string | null;
  title?: string;
}

/**
 * An Admin's Delete (Joel 2026-11-14), in one transaction: the story goes exactly as its
 * owner's Delete takes it, whatever changed since the Admin opened it (an Admin's
 * Delete names no review tag; the decisions still name what was reviewed): its status log, others'
 * hearts and its storyFile rows, transcripts and captions included, with it (story_erasure_cascade;
 * TC19), its search row (story_search), and its picture folder is queued (story_picture_folder) for
 * housekeeping's final pass. Answers the ids of its videos at Bunny, read before the rows go (as
 * the owner's Delete reads them), which api-admin then deletes at once. api-admin's login may
 * delete stories (erasure's permission) and read storyFile rows.
 */
const DELETE_SQL = `BEGIN TRANSACTION;
  LET $story = type::record('story', $id);
  IF !record::exists($story) { THROW 'moderation_cmd:not_found' };
  LET $videos = (SELECT VALUE record::id(id) FROM storyFile
    WHERE story = $story AND format != 'image');
  LET $gone = (DELETE $story RETURN BEFORE);
  IF array::len($gone) = 0 { THROW 'moderation_cmd:not_written' };
  { videos: $videos, title: $gone[0].title };
  COMMIT TRANSACTION;`;

/** What the list asks for: its state, order and filters, and the page. */
export interface ListQuery {
  state: ListState;
  sort: Sort;
  themes: string[];
  format: string | undefined;
  q: string | undefined;
  /** The last row's [sort time, id] on the page before; undefined for the first page. */
  after: [string, string] | undefined;
  take: number;
  /** Count drafts never sent too (Admins only). */
  drafts: boolean;
}

/**
 * The moderators' queries: the list and its counts, one story under review, and the decisions on
 * it. The database itself checks each decision (storyStatusLog_step); its refusals are thrown
 * as the API's problems (decisions.ts, decisionProblem).
 */
@Injectable()
export class ModerationStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * One page of the list (up to `take` rows), how many stories each state holds, and how many of
   * the asked state's stories are in each format. One transaction, so all of it is the list at one
   * moment: a decision made while it is read shows on the next load, never in one part only.
   */
  async list(query: ListQuery): Promise<{
    rows: ListRow[];
    states: Record<ListState, number | null>;
    formats: { format: string; n: number }[];
  }> {
    const { state, sort } = query;
    const sql =
      'BEGIN TRANSACTION;' +
      HELD_LET +
      (state === 'draft' ? listDraftsSql(sort) : listLoggedSql(sort)) +
      STATE_COUNTS_SQL +
      formatCountsSql(state) +
      'COMMIT TRANSACTION;';
    const results = await runQuery(this.db, sql, {
      ...loggedState(state),
      themes: query.themes,
      format: query.format,
      q: query.q,
      after: query.after,
      take: query.take,
      drafts: query.drafts,
    });
    const [rows, states, formats] = results.slice(-4, -1) as [
      ListRow[],
      Record<ListState, number | null>,
      { format: string; n: number }[],
    ];
    return { rows, states, formats };
  }

  /** The story and its status log (see STORY_SQL); undefined when there is no such story. */
  async story(
    id: string,
  ): Promise<{ story: StoryRow; log: EntryRow[] } | undefined> {
    const results = await runQuery(this.db, STORY_SQL, { id });
    const [rows, log] = results.slice(-2) as [StoryRow[], EntryRow[]];
    return rows[0] ? { story: rows[0], log } : undefined;
  }

  /** Whether the sender's email and IP address are on the block list; neither given: false. */
  async senderBlocked(
    email: string | null,
    ip: string | null,
  ): Promise<{ email: boolean; ip: boolean }> {
    if (!email && !ip) return { email: false, ip: false };
    return (
      await runQuery(this.db, BLOCKED_SQL, {
        email: email ?? undefined,
        ip: ip ?? undefined,
      })
    ).at(-1) as { email: boolean; ip: boolean };
  }

  /** The files the story shows now, read before they are looked up at the video host. */
  async files(id: string): Promise<StoryFiles | undefined> {
    const [files] = (await runQuery(
      this.db,
      `SELECT time::now() AS at,
         IF mediaFile != NONE { {
           id: <string> record::id(mediaFile),
           ownPicture: mediaFile.format = 'video' AND mediaFile.renderOf = NONE,
           thumbnailPath: mediaFile.thumbnailPath
         } } AS media,
         IF image != NONE { record::id(image.file) } AS image
       FROM ONLY type::record('story', $id)`,
      { id },
    )) as [StoryFiles | null | undefined];
    return files ?? undefined;
  }

  /**
   * Runs one decision; answers the story's version, the tag the next decision names and the
   * story's title (for the request's event, LGG-3).
   */
  async decide(input: {
    id: string;
    reviewed: Reviewed;
    action: Decision;
    by: RecordId;
    /** The Moderator's or Admin's verified email; the database requires it. */
    staffEmail?: string;
    comment?: string;
    anyway?: boolean;
    /** Approve and Show again: when the files were looked up, and any refusal that found. */
    checked?: { at?: string; refusal?: HeldRefusal };
  }): Promise<{ version: number; tag: string; title?: string }> {
    const run = (skip: boolean) =>
      retryOnConflict(
        () =>
          runQuery(this.db, DECIDE_SQL, {
            id: input.id,
            entry: input.reviewed.entry,
            media: input.reviewed.media ?? undefined,
            image: input.reviewed.image ?? undefined,
            action: input.action,
            by: input.by,
            staffEmail: input.staffEmail,
            comment: input.comment,
            skip: skip ? true : undefined,
            anyway: input.anyway === true ? true : undefined,
            checkedAt: input.checked?.at,
            held: input.checked?.refusal !== undefined,
          }),
        { record: `story:${input.id}` },
      );
    let results: unknown[];
    try {
      try {
        results = await run(input.anyway === true);
      } catch (err) {
        // Approve anyway when the wait has just ended: nothing to skip, so an ordinary approval.
        const message = err instanceof Error ? err.message : String(err);
        if (
          !input.anyway ||
          !message.includes('status_step: skippedMediaWait')
        ) {
          throw err;
        }
        results = await run(false);
      }
    } catch (err) {
      if (String(err).includes('moderation_cmd:held')) {
        input.checked?.refusal?.raise();
      }
      throw decisionProblem(err);
    }
    const row = results.at(-2) as Decided;
    return {
      version: row.version,
      title: row.title,
      tag: reviewTag({
        entry: row.entry,
        media: row.media ?? null,
        image: row.image ?? null,
        // The same files, so still what this moderator's page showed.
        mediaHash: input.reviewed.mediaHash,
        imageHash: input.reviewed.imageHash,
      }),
    };
  }

  /** Deletes the story (see DELETE_SQL); answers its videos' ids at Bunny and its title. */
  async deleteStory(id: string): Promise<{ videos: string[]; title?: string }> {
    try {
      const results = await retryOnConflict(
        () => runQuery(this.db, DELETE_SQL, { id }),
        { record: `story:${id}` },
      );
      const gone = results.at(-2) as
        { videos?: string[]; title?: string } | undefined;
      return { videos: gone?.videos ?? [], title: gone?.title };
    } catch (err) {
      throw decisionProblem(err);
    }
  }
}
