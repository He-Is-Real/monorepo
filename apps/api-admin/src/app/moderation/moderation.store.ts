import { Inject, Injectable } from '@nestjs/common';
import { retryOnConflict, runQuery, SURREAL } from '@heisreal/database';
import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import { STORY_FILTERS_LET, storyFiltersWhere } from '@heisreal/story-filters';
import type { RatingFacts } from '../ai-check/ai-check-state';
import { ratingFacts } from '../ai-check/story-ratings.store';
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
 * "visibility of users who might be preparing spam or other malicious activities". `all` holds the
 * others' stories together (an Admin's drafts, never a Moderator's), each row with its own state.
 */
export const LIST_STATES = [
  'pending',
  'processing',
  'editing',
  'hidden',
  'rejected',
  'draft',
  'all',
] as const;
export type ListState = (typeof LIST_STATES)[number];
/** What one story's state can be: every list's but `all`. */
export type RowState = Exclude<ListState, 'all'>;

/**
 * The list's orders. `oldest` (the default, the old queue's) and `newest` by when the
 * story entered its state; `changed` by when the story last changed, newest first. Each breaks
 * ties by the row's id, the same way round, so paging never repeats or skips a row. `rating`, for
 * stories waiting for review only, by the AI check's main rating, lowest first; those without one
 * come last, and equal ones oldest first.
 */
export const SORTS = ['oldest', 'newest', 'changed', 'rating'] as const;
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
 * The waiting stories whose approval would be refused, by the approval's own rules
 * (fn::story::approval_problem, fn::story::approval_wait): `$judged`, each status entry's id with
 * `why`: the refusal (`wait`: the upload link's, which has a time, else the files' processing, else
 * the transcript) and what a person must look at (`problem`, MEDIA_PROBLEM). Those without a
 * problem, `$heldIds`, are the `processing` list and not in `pending`: a story a person must act on
 * stays in `pending`, as waiting longer doesn't help it. A story with no file has nothing to wait
 * for, so it is never judged. Worked out once per request, from each story's content read once:
 * through its link, the rules read it again for every field.
 * `entries`: the status entries to judge, every one for the list, one story's current one for its
 * review page, so the two never disagree.
 */
const heldLet = (entries: string) => `
  LET $now = time::now();
  LET $judged = (SELECT * FROM (SELECT id, {
      LET $s = story.*;
      LET $wait = fn::story::approval_wait($s, $now);
      LET $refusal = IF $wait != NONE { $wait } ELSE { fn::story::approval_problem($s) };
      IF $refusal != NONE { { wait: $refusal, problem: ${MEDIA_PROBLEM('$s')} } }
    } AS why
    FROM ${entries}
    WHERE status = 'pending' AND story.currentStatus = id
      AND (story.mediaFile != NONE OR story.image != NONE)) WHERE why != NONE);
  LET $heldIds = (SELECT VALUE id FROM $judged WHERE why.problem = NONE);`;
const HELD_LET = heldLet('storyStatusLog WITH INDEX storyStatusLog_queue');

/**
 * The rows of a logged state (`all`: of every one): the status entries the stories point at
 * (their current state). `processing` and `pending` share the waiting stories between them.
 */
function loggedWhere(state: ListState): string {
  const current = 'story.currentStatus = id';
  switch (state) {
    case 'all':
      return `status INSIDE ['pending', 'editing', 'hidden', 'rejected'] AND ${current}`;
    case 'processing':
      return `status = 'pending' AND ${current} AND id INSIDE $heldIds`;
    case 'pending':
      return `status = 'pending' AND ${current} AND id NOTINSIDE $heldIds`;
    default:
      return `status = '${state}' AND ${current}`;
  }
}

/** Above every rating, so a story without one comes last. */
const UNRATED = 101;

/** Where a page starts after the cursor (`$after`: ListQuery.after, or NONE), for `paging`. */
const CURSOR_LET = `
  LET $c = IF $after != NONE { <datetime> $after[0] };
  LET $cEntry = IF $after != NONE { type::record('storyStatusLog', $after[1]) };
  LET $cStory = IF $after != NONE { type::record('story', $after[1]) };
  LET $cRank = $after[2];
  LET $asOf = IF $after[3] != NONE { <datetime> $after[3] } ELSE { time::now() };`;

/**
 * The rows after the cursor, and the order, by sort: `t` is the sort's time, `id` the row's own
 * id (the tiebreak), `cid` the cursor's id in the row's table. A draft's id and a status entry's
 * are compared as the same kind of text, so one cursor pages `all` through both.
 */
function paging(sort: Sort, t: string, cid: '$cEntry' | '$cStory') {
  const [cmp, dir] = sort === 'oldest' ? ['>', 'ASC'] : ['<', 'DESC'];
  return {
    after: `AND ($c = NONE OR ${t} ${cmp} $c OR (${t} = $c AND id ${cmp} ${cid}))`,
    order: `ORDER BY ${sort === 'changed' ? 'updatedAt' : 'since'} ${dir}, key ${dir}`,
  };
}

/** What a row of a logged state shows, read from its status entry; after `$whys`. */
const ROW_FIELDS = `record::id(id) AS key, record::id(story) AS id, action, at AS since,
    ${LIST_FIELDS('story')},
    {
      LET $story = story;
      array::max(SELECT VALUE at FROM storyStatusLog WITH INDEX storyStatusLog_story
        WHERE story = $story AND action = 'sent')
    } AS sentAt,
    {
      LET $id = id;
      LET $why = array::first(SELECT VALUE why FROM $whys WHERE id = $id);
      IF $why = NONE { { state: status, mediaProblem: ${MEDIA_PROBLEM('story')} } }
      ELSE IF $why.problem = NONE { { state: 'processing', wait: $why.wait } }
      ELSE { { state: status, mediaProblem: $why.problem } }
    } AS standing,
    {
      LET $story = story;
      LET $entry = { status: status };
      ${ratingFacts()}
    } AS rating`;

/**
 * A logged state: the status entries the story points at (its current state), on the status
 * log's (status, at) index (storyStatusLog_queue): `oldest` is the old queue's order. An old
 * entry of a story that has moved on is skipped. The page is picked first (`page`) and only its own
 * rows are then read in full (`rows`): what a row shows costs several reads. After HELD_LET, whose
 * judgement a row keeps: judged again here, a job whose time runs out meanwhile would change it.
 */
function loggedSql(state: ListState, sort: Sort) {
  const p = paging(
    sort,
    sort === 'changed' ? 'story.updatedAt' : 'at',
    '$cEntry',
  );
  return {
    page: `
  LET $page = (SELECT id, record::id(id) AS key, at AS since, story.updatedAt AS updatedAt
    FROM storyStatusLog WITH INDEX storyStatusLog_queue
    WHERE ${loggedWhere(state)} ${FILTERS('story.')}
      ${p.after}
    ${p.order} LIMIT $take).map(|$p| $p.id);
  LET $whys = (SELECT * FROM $judged WHERE id INSIDE $page);`,
    rows: `SELECT ${ROW_FIELDS}
  FROM $page ${p.order}`,
  };
}

/**
 * As loggedSql, in the `rating` order: each waiting story's rating is read first, to sort by. They
 * number in the tens, so no stored sort key is needed. Every page sorts by the ratings there were
 * at the first one (`$asOf`), so one that lands between two pages makes no story repeat or go missing.
 */
function ratedSql(state: ListState) {
  const order = 'ORDER BY rank ASC, since ASC, key ASC';
  return {
    page: `
  LET $ranked = (SELECT id, record::id(id) AS key, at AS since, {
      LET $story = story;
      LET $entry = { status: status };
      LET $facts = ${ratingFacts('$asOf')};
      $facts.rating.main ?? ${UNRATED}
    } AS rank
    FROM storyStatusLog WITH INDEX storyStatusLog_queue
    WHERE ${loggedWhere(state)} ${FILTERS('story.')});
  LET $ranks = (SELECT * FROM $ranked
    WHERE $c = NONE OR [rank, since, id] > [$cRank, $c, $cEntry]
    ${order} LIMIT $take);
  LET $page = $ranks.map(|$r| $r.id);
  LET $whys = (SELECT * FROM $judged WHERE id INSIDE $page);`,
    rows: `SELECT ${ROW_FIELDS}, {
      LET $id = id;
      array::first(SELECT VALUE rank FROM $ranks WHERE id = $id)
    } AS rank, $asOf AS asOf
  FROM $page ${order}`,
  };
}

/** Drafts never sent (Admins only): no status entry; by when they were started. */
function draftsSql(sort: Sort): string {
  const p = paging(
    sort,
    sort === 'changed' ? 'updatedAt' : 'createdAt',
    '$cStory',
  );
  return `SELECT record::id(id) AS key, record::id(id) AS id, createdAt AS since,
    ${LIST_FIELDS('$this')}, { state: 'draft' } AS standing
  FROM story
  WHERE currentStatus = NONE ${FILTERS('')}
    ${p.after}
  ${p.order} LIMIT $take`;
}

/**
 * One page of the list. After HELD_LET; bind the filters, `$after` = [sort time, row id] or NONE,
 * `$take`. An Admin's `all` is the first `$take` of the logged stories' page and the drafts' page
 * put in one order.
 */
function listSql({ state, sort, drafts }: ListQuery): string {
  const start = STORY_FILTERS_LET + CURSOR_LET;
  if (state === 'draft') return `${start} ${draftsSql(sort)};`;
  const { page, rows } =
    sort === 'rating' ? ratedSql(state) : loggedSql(state, sort);
  if (state !== 'all' || !drafts) return `${start} ${page} ${rows};`;
  const { order } = paging(sort, 'since', '$cEntry');
  return `${start} ${page}
  LET $logged = (${rows});
  LET $drafted = (${draftsSql(sort)});
  SELECT * FROM array::concat($logged, $drafted) ${order} LIMIT $take;`;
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
    processing: array::len($heldIds),
    editing: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'editing' AND story.currentStatus = id),
    hidden: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'hidden' AND story.currentStatus = id),
    rejected: array::len(SELECT VALUE id FROM storyStatusLog WITH INDEX storyStatusLog_queue
      WHERE status = 'rejected' AND story.currentStatus = id),
    draft: IF $drafts { array::len(SELECT VALUE id FROM story WHERE currentStatus = NONE) }
  };`;

/** The asked state's stories by format, filtered but for the format. */
function formatCountsSql({ state, drafts }: ListQuery): string {
  const drafted = `SELECT primaryFormat AS format, count() AS n FROM story
         WHERE currentStatus = NONE ${FILTERS('', false)} GROUP BY format`;
  if (state === 'draft') return `${drafted};`;
  const logged = `SELECT story.primaryFormat AS format, count() AS n
         FROM storyStatusLog WITH INDEX storyStatusLog_queue
         WHERE ${loggedWhere(state)} ${FILTERS('story.', false)} GROUP BY format`;
  if (state !== 'all' || !drafts) return `${logged};`;
  return `SELECT format, math::sum(n) AS n
         FROM array::concat((${logged}), (${drafted})) GROUP BY format;`;
}

/**
 * One story under review (task 3.2): what the public would see, its files' processing state, the
 * transcript of the file it uses now (never the captions, REQ-TRN-021), and its status log with moderators' notes and, on a moderator's entry, the staff member's email
 * (Joel 2026-11-17); never an entry's user id (`by`). Of the person, beyond their byline,
 * only what an Admin gets: the email and IP address it was sent with (block list) and whether
 * they let us share it on social media. Last, why it
 * can't be approved yet, when the list has it under `processing` (HELD_LET). One transaction, so
 * its state and that wait are of one moment.
 */
const STORY_SQL = `BEGIN TRANSACTION;
  LET $s = type::record('story', $id);
  ${heldLet('(SELECT VALUE currentStatus FROM $s WHERE currentStatus != NONE)')}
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
    IF mediaFile != NONE { mediaFile.transcript } AS transcript,
    IF socialMediaSharingConsent != NONE { record::id(socialMediaSharingConsent) } AS sharingVersion,
    socialMediaSharingConsentAgreedAt AS sharingAt
  FROM $s;
  SELECT id, action, status, actor, comment, unusableReason, staffEmail, at,
    IF at > fn::story::sender_ips_expire_before() { senderIp } AS senderIp, senderEmail
  FROM storyStatusLog WITH INDEX storyStatusLog_story
    WHERE story = $s ORDER BY at ASC, id ASC;
  SELECT VALUE why.wait FROM $judged WHERE id INSIDE $heldIds;
  COMMIT TRANSACTION;`;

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
  /** On a row with a status entry: what its AI check's state is worked out from. */
  rating?: Opt<RatingFacts>;
  /** With the `rating` sort: what the row is sorted by, and when the first page was read. */
  rank?: number;
  asOf?: string;
  standing: {
    state: RowState;
    mediaProblem?: Opt<string>;
    /** On a `processing` row: the database's refusal, `<code>: <words>` (decisions.ts, waitOf). */
    wait?: Opt<string>;
  };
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
  /** The social media sharing consent ticked for it (Admins only), and when. */
  sharingVersion?: Opt<number>;
  sharingAt?: Opt<string>;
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
  /**
   * The last row's [sort time, id] on the page before, and with the `rating` sort its rank
   * and when the first page was read; undefined for the first page.
   */
  after: [string, string] | [string, string, number, string] | undefined;
  take: number;
  /** Count drafts never sent too, and list them in `all` (Admins only). */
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
    states: Record<RowState, number | null>;
    formats: { format: string; n: number }[];
  }> {
    const sql =
      'BEGIN TRANSACTION;' +
      HELD_LET +
      listSql(query) +
      STATE_COUNTS_SQL +
      formatCountsSql(query) +
      'COMMIT TRANSACTION;';
    const results = await runQuery(this.db, sql, {
      themes: query.themes,
      format: query.format,
      q: query.q,
      after: query.after,
      take: query.take,
      drafts: query.drafts,
    });
    const [rows, states, formats] = results.slice(-4, -1) as [
      ListRow[],
      Record<RowState, number | null>,
      { format: string; n: number }[],
    ];
    return { rows, states, formats };
  }

  /**
   * The story, its status log and, as a `processing` row's, its `wait` (see STORY_SQL); undefined
   * when there is no such story.
   */
  async story(
    id: string,
  ): Promise<{ story: StoryRow; log: EntryRow[]; wait?: string } | undefined> {
    const results = await runQuery(this.db, STORY_SQL, { id });
    const [rows, log, waits] = results.slice(-4, -1) as [
      StoryRow[],
      EntryRow[],
      string[],
    ];
    return rows[0] ? { story: rows[0], log, wait: waits[0] } : undefined;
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
