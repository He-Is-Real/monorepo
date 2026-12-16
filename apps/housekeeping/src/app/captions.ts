import { runQuery } from '@heisreal/database';
import { note } from '@heisreal/logging/event';
import { type CaptionsReport } from '@heisreal/story-cards/captions';
import {
  captionsWantedForVideo,
  failedRead,
  syncChecked,
} from '@heisreal/story-cards/captions-store';
import type { LibraryVideo } from './stream';
import type { Task, TaskContext, TaskResult } from './tasks';
import { isStoryVideo } from './videos';

/**
 * Captions at Bunny (TC13 to TC15, owner 2026-12-15; REQ-TRN-022): a story's captions are at
 * Bunny only while it is published. The service that changes a story puts them right in the same
 * request (story-cards captions.ts); when that fails (an ERROR line then) or a write never got
 * there, this chore repairs it the next night (TC15 B):
 * - a story video with captions whose story isn't published (or no longer uses it, or whose file
 *   has no captions), or is deleted (its file rows went with it, TC19, and deleting the video at
 *   Bunny failed): Bunny's captions are deleted;
 * - a published story's video missing its captions, or with another language too: the
 *   other language is deleted and its captions uploaded.
 * Bunny's paged video list says which captions each video has (a handful of calls, not one per
 * story); only the videos that need a repair are touched, each read again just before (the file
 * row and its story as they are now), and read again after an upload, so a story that changed
 * meanwhile is left as it now is. Each repair is an ERROR line (something earlier failed to do
 * it); a repair that fails is a WARNING line with its timings, counted in the chore's ERROR line
 * and tried again the next night.
 */
const PUBLISHED_SQL = `
  SELECT <string> record::id(mediaFile) AS video, mediaFile.captions.language AS language
  FROM story WHERE mediaFile != NONE AND currentStatus.status = 'approved';`;

/** Of these Bunny video ids, the ones a story file row names (never a site or unknown video). */
const KNOWN_SQL = `
  SELECT VALUE <string> record::id(id)
  FROM $videos.map(|$v| type::record('storyFile', $v)) WHERE format IN ['video', 'audio'];`;

/** Which videos need their captions put right, oldest change first (Bunny's list order). */
export function captionRepairs(
  videos: readonly LibraryVideo[],
  published: ReadonlyMap<string, string | null>,
  known: ReadonlySet<string>,
): string[] {
  const repairs: string[] = [];
  for (const v of videos) {
    const at = v.captions === undefined ? [] : v.captions;
    if (!published.has(v.guid)) {
      // A deleted story's video has no row any more: its title at Bunny says it is a story's.
      const ours = known.has(v.guid) || isStoryVideo(v);
      if (at?.length !== 0 && ours) repairs.push(v.guid);
      continue;
    }
    const lang = published.get(v.guid) ?? null;
    // Unreadable (null): the repair asks Bunny for this video again, and reports it if it fails.
    const wrong =
      at === null ||
      at.some((l) => l !== lang) ||
      (lang !== null && !at.includes(lang));
    if (wrong) repairs.push(v.guid);
  }
  return repairs;
}

async function publishedCaptions(
  ctx: Pick<TaskContext, 'db'>,
): Promise<Map<string, string | null>> {
  const rows = (await runQuery(ctx.db, PUBLISHED_SQL)).at(-1) as {
    video: string;
    language?: string | null;
  }[];
  return new Map(rows.map((r) => [r.video, r.language ?? null]));
}

async function knownVideos(
  ctx: Pick<TaskContext, 'db'>,
  videos: string[],
): Promise<Set<string>> {
  if (videos.length === 0) return new Set();
  const ids = (await runQuery(ctx.db, KNOWN_SQL, { videos })).at(-1);
  return new Set(Array.isArray(ids) ? (ids as string[]) : []);
}

/**
 * One line per change a repair made or failed to make, with its timings: ERROR for a change made
 * (the in-request step that should have done it failed or never ran), WARNING for one that
 * failed (the chore's ERROR line counts it; the next night tries again).
 */
function recordRepair(report: CaptionsReport): void {
  if (report.outcome !== 'ok' && report.outcome !== 'failed') return;
  const failed = report.outcome === 'failed';
  note(
    { task: 'captions-at-bunny', captions: report },
    {
      severity: failed ? 'WARNING' : 'ERROR',
      message: failed
        ? `Captions at Bunny could not be put right: video ${report.video_id}`
        : `Captions at Bunny were wrong and are put right: video ${report.video_id}`,
    },
  );
}

export const captionsAtBunnyTask: Task = {
  name: 'captions-at-bunny',
  async run(ctx): Promise<TaskResult> {
    const { stream, captions } = ctx;
    // Without Bunny's key (start.ts logged why) the repairs wait for the next run.
    if (!stream || !captions) {
      return { selected: [], deleted: [], failed: [], more: true };
    }
    const { videos, complete } = await stream.list();
    const published = await publishedCaptions(ctx);
    const withCaptions = videos
      .filter((v) => v.captions === null || v.captions?.length)
      .map((v) => v.guid);
    const known = await knownVideos(ctx, withCaptions);
    const repairs = captionRepairs(videos, published, known);
    const selected = repairs.slice(0, ctx.maxDeletions);
    const result: TaskResult = {
      selected,
      deleted: [],
      failed: [],
      more: repairs.length > ctx.maxDeletions || !complete,
    };
    if (ctx.dryRun) return result;
    for (const video of selected) {
      const wanted = await captionsWantedForVideo(ctx.db, video).catch(
        () => undefined,
      );
      if (wanted === undefined) {
        recordRepair(failedRead(video, 'nightly'));
        result.failed.push(video);
        continue;
      }
      // Checked after an upload: a Hide or Edit saved meanwhile wins (store's syncChecked). No file
      // row (null): its story is deleted, so it should have no captions.
      const reports = await syncChecked(
        ctx.db,
        captions,
        wanted ?? { videoId: video, captions: null },
        { reason: 'nightly', upload: 'if_missing' },
      );
      reports.forEach(recordRepair);
      if (reports.some((r) => r.outcome === 'failed'))
        result.failed.push(video);
      else if (reports.some((r) => r.outcome === 'ok'))
        result.deleted.push(video);
    }
    return result;
  },
};
