import { retryOnConflict, runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';

/** fn::media::queue_job's answer: the job's id, and its story's (the ordering key). */
export interface QueuedJob {
  job: string;
  story: string;
  video: string;
}

/**
 * A job written down but not sent yet: a check or render this service opened, or a transcribe job
 * the result writer opened whose first send failed (TC4).
 */
export interface OpenJob {
  job: string;
  kind: 'check' | 'render' | 'transcribe';
  video: string;
}

/**
 * The media jobs' rows (the mediaJob table), on api-user's own login: the check job for the file
 * this video is (storyFile:<video id>), or the reason added to its open one. Undefined when no
 * file row names this video, or the database opens no new job for it.
 */
export function queueCheckJob(
  db: SurrealQueryable,
  videoId: string,
  reason: string,
): Promise<QueuedJob | undefined> {
  return retryOnConflict(
    async () =>
      (
        (await runQuery(
          db,
          `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', $reason)`,
          { video: videoId, reason },
        )) as [QueuedJob | undefined]
      )[0],
    { record: `storyFile:${videoId}` },
  );
}

/** A story's open jobs that haven't been sent yet, oldest first. */
export async function unsentStoryJobs(
  db: SurrealQueryable,
  story: string,
): Promise<OpenJob[]> {
  return (
    (await runQuery(
      db,
      // queuedAt is selected because SurrealDB 3 orders only by a selected field.
      `SELECT <string> record::id(id) AS job, kind, <string> record::id(file) AS video, queuedAt
           FROM mediaJob
          WHERE doneAt = NONE AND sentAt = NONE
            AND file IN (SELECT VALUE id FROM storyFile WHERE story = type::record('story', $story))
          ORDER BY queuedAt`,
      { story },
    )) as [OpenJob[]]
  )[0];
}

/** Records that a job went out on `media-jobs` (sentAt, sends). */
export async function markJobSent(
  db: SurrealQueryable,
  job: string,
): Promise<void> {
  await retryOnConflict(
    () =>
      runQuery(
        db,
        `UPDATE type::record('mediaJob', $job) SET sentAt = time::now(), sends += 1 RETURN NONE`,
        { job },
      ),
    { record: `mediaJob:${job}` },
  );
}
