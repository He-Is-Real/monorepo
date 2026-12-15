import { runQuery } from '@heisreal/database';
import {
  type BunnyCaptions,
  type CaptionsReason,
  type CaptionsReport,
  type CaptionsWanted,
  recordCaptions,
  type StoredCaptions,
  syncCaptions,
} from './captions';

/** A database connection, as runQuery takes it. */
type SurrealQueryable = Parameters<typeof runQuery>[0];

/**
 * What should be at Bunny for a story's video or audio file, read as it is now (captions.ts):
 * the file's captions while the story is published and still uses the file, otherwise none.
 * Read with the caller's own login: api-admin, workflow and housekeeping read the file's
 * captions (storyFile.captions: services only, TC16); api-user reads with the person's own
 * session, which never publishes and can't read captions (NONE: nothing wanted). A login that
 * can't read a waiting story's status sees NONE there: not published.
 */
const BY_STORY_SQL = `
  LET $s = (SELECT mediaFile, currentStatus.status AS status FROM ONLY type::record('story', $id));
  LET $f = IF $s.mediaFile != NONE { (SELECT id, format, captions FROM ONLY $s.mediaFile) };
  RETURN IF $f = NONE OR $f.format NOT IN ['video', 'audio'] { NONE } ELSE {
    { videoId: <string> record::id($f.id),
      captions: IF $s.status = 'approved' { $f.captions ?? NONE } }
  };`;

/** The same for one Bunny video, by its file row (the nightly run's repairs). */
const BY_VIDEO_SQL = `
  LET $f = (SELECT id, format, captions, story FROM ONLY type::record('storyFile', $video));
  LET $s = IF $f != NONE AND record::exists($f.story) {
    (SELECT mediaFile, currentStatus.status AS status FROM ONLY $f.story)
  };
  RETURN IF $f = NONE { NONE } ELSE {
    { videoId: $video,
      captions: IF $s != NONE AND $s.status = 'approved' AND $s.mediaFile = $f.id
        { $f.captions ?? NONE } }
  };`;

/** The query's answer: captions NONE comes back as undefined. */
interface WantedRow {
  videoId: string;
  captions?: StoredCaptions | null;
}

function wanted(row: WantedRow | null | undefined): CaptionsWanted | null {
  if (!row || typeof row.videoId !== 'string') return null;
  return { videoId: row.videoId, captions: row.captions ?? null };
}

/** What should be at Bunny for the story's file now; null when it has no video or audio file. */
export async function captionsWantedForStory(
  db: SurrealQueryable,
  storyId: string,
): Promise<CaptionsWanted | null> {
  const results = await runQuery(db, BY_STORY_SQL, { id: storyId });
  return wanted(results.at(-1) as WantedRow | undefined);
}

/** What should be at Bunny for this video now; null when no file row names it. */
export async function captionsWantedForVideo(
  db: SurrealQueryable,
  videoId: string,
): Promise<CaptionsWanted | null> {
  const results = await runQuery(db, BY_VIDEO_SQL, { video: videoId });
  return wanted(results.at(-1) as WantedRow | undefined);
}

/**
 * Puts the story's captions at Bunny right, as captions.ts says, after the change that called it
 * was saved; off (null) Bunny or no video: nothing. Never throws, so it never undoes the change:
 * a failure is recorded (one ERROR line) and left to the nightly run.
 *
 * `takenDown`: the story's video when the change left the story unpublished, or may have; null
 * when it left it published. When the story can't be read, that video's captions are deleted
 * anyway ({@link deleteUnreadCaptions}, TC18 A); with null, nothing is.
 */
export async function syncStoryCaptions(
  db: SurrealQueryable,
  bunny: BunnyCaptions | null,
  storyId: string,
  reason: CaptionsReason,
  takenDown: string | null,
): Promise<CaptionsReport | null> {
  return syncWanted(
    db,
    bunny,
    () => captionsWantedForStory(db, storyId),
    `story:${storyId}`,
    {
      reason,
      upload: 'always',
    },
    takenDown,
  );
}

/**
 * The same for one Bunny video (the transcript's file): its file's
 * story as it is now. Never throws. Nothing is deleted when that can't be read: a new
 * transcript never takes a story down.
 */
export async function syncVideoCaptions(
  db: SurrealQueryable,
  bunny: BunnyCaptions | null,
  videoId: string,
  reason: CaptionsReason,
  upload: 'always' | 'if_missing' = 'always',
): Promise<CaptionsReport | null> {
  return syncWanted(
    db,
    bunny,
    () => captionsWantedForVideo(db, videoId),
    videoId,
    {
      reason,
      upload,
    },
  );
}

/** Reads what is wanted, makes Bunny match it ({@link syncChecked}) and records each change. */
async function syncWanted(
  db: SurrealQueryable,
  bunny: BunnyCaptions | null,
  read: () => Promise<CaptionsWanted | null>,
  id: string,
  options: SyncOptions,
  takenDown: string | null = null,
): Promise<CaptionsReport | null> {
  if (!bunny) return null;
  let target: CaptionsWanted | null;
  try {
    target = await read();
  } catch {
    // The change itself was saved; the nightly run repairs what is left.
    if (takenDown) {
      return deleteUnreadCaptions(bunny, takenDown, options.reason);
    }
    recordCaptions(failedRead(id, options.reason));
    return null;
  }
  if (!target) return null;
  const reports = await syncChecked(db, bunny, target, options);
  reports.forEach(recordCaptions);
  return reports.at(-1) ?? null;
}

interface SyncOptions {
  reason: CaptionsReason;
  upload: 'always' | 'if_missing';
}

/**
 * Makes Bunny's captions on `target`'s video what it says (syncCaptions), then, after an upload
 * (a failed one too: Bunny may have stored it), reads that same video's file row again. A change
 * saved while the upload was in flight (Hide, Send back, an Edit that replaces the video) may
 * have found nothing to delete before the upload landed; if that video is no longer the published
 * story's file with captions, its captions are deleted at once. Narrows the race to one read, not
 * closed: the nightly run is the backstop.
 *
 * Fails closed: when that read fails the captions are deleted too, since they may be at Bunny
 * only while the story is known to be published. That is a failure (`db_unavailable`, with
 * `delete_failure_code` when the delete failed as well), even when the delete worked: a
 * published story has lost its captions until the nightly run.
 *
 * Answers every report, in order; never throws. The caller records them (the last one is the
 * video's state).
 */
export async function syncChecked(
  db: SurrealQueryable,
  bunny: BunnyCaptions,
  target: CaptionsWanted,
  options: SyncOptions,
): Promise<CaptionsReport[]> {
  const report = await syncCaptions(bunny, target, options);
  // Any upload tried, even one that failed: Bunny may have stored it and lost the reply.
  if (report.upload_ms === undefined) return [report];
  let unread = false;
  const after = await captionsWantedForVideo(db, target.videoId).catch(() => {
    unread = true;
    return null;
  });
  if (after?.captions) return [report];
  const unpublished = { videoId: target.videoId, captions: null };
  const undo = await syncCaptions(bunny, unpublished, options);
  return [report, unread ? unreadReport(undo) : undo];
}

/** The delete made because the story couldn't be read: a failure, whatever the delete did. */
function unreadReport(undo: CaptionsReport): CaptionsReport {
  return {
    ...undo,
    outcome: 'failed',
    failure_code: 'db_unavailable',
    ...(undo.outcome === 'failed'
      ? { delete_failure_code: undo.failure_code }
      : {}),
  };
}

/**
 * Deletes the captions of a video whose story was, or may have been, taken down and can't be read
 * (TC18 A), and records it as a failure ({@link unreadReport}). If the story was published again
 * at that moment, its captions are missing until the nightly run. Never throws.
 */
export async function deleteUnreadCaptions(
  bunny: BunnyCaptions,
  videoId: string,
  reason: CaptionsReason,
): Promise<CaptionsReport> {
  const unpublished = { videoId, captions: null };
  const report = unreadReport(
    await syncCaptions(bunny, unpublished, { reason }),
  );
  recordCaptions(report);
  return report;
}

/** A report for a story or video whose file couldn't be read (ids only). */
export function failedRead(id: string, reason: CaptionsReason): CaptionsReport {
  return {
    reason,
    video_id: id,
    want: 'unpublished',
    listed: [],
    deleted: [],
    duration_ms: 0,
    slow: false,
    outcome: 'failed',
    failure_code: 'db_unavailable',
    tries: 1,
  };
}
