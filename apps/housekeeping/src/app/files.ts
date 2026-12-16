import {
  DETACHED_FILE_DELETE,
  DETACHED_FILES_DUE,
  type DetachedFile,
  retryOnConflict,
  runQuery,
} from '@heisreal/database';
import { STORY_IMAGE_PATH } from '@heisreal/story-cards/upload-signing';
import type { Task, TaskContext, TaskResult } from './tasks';

/**
 * Not a person's file: a picture outside the stories' folders (dev-seed's fixed pictures, which
 * every reset reuses).
 */
const keep = (f: DetachedFile) =>
  f.format === 'image' && !STORY_IMAGE_PATH.test(f.key);

/**
 * Deletes a file's row. It fences the person, so it may conflict with their own write at that
 * moment: the retry deletes it then.
 */
async function deleteRow(ctx: Pick<TaskContext, 'db'>, key: string) {
  const results = await retryOnConflict(
    () => runQuery(ctx.db, DETACHED_FILE_DELETE, { key }),
    { record: `storyFile:${key}` },
  );
  if (results.at(-1) !== false) throw new Error('The file’s row was kept');
}

/**
 * Replaced and removed files (db review 2, section 6 item 7): a video, audio file or picture
 * its story stopped pointing at (storyFile.detachedAt), once no upload link for it can still be
 * used. The file goes at Bunny Stream or in the images zone (already gone is fine: a 404 counts
 * as done, so a dev-seed placeholder's made-up id costs one 404), then its row, whole (TC19), with
 * its media jobs. A file that couldn't be deleted keeps its row, so the next night tries again. A
 * picture outside the stories' folders (dev-seed's) is never deleted, only its row. A kind whose key
 * couldn't be read waits. Ids in the logs are the Bunny video id or the picture's path.
 */
export const detachedFilesTask: Task = {
  name: 'detached-files',
  async run(ctx): Promise<TaskResult> {
    const [found] = (await runQuery(ctx.db, DETACHED_FILES_DUE, {
      limit: ctx.maxDeletions + 1,
    })) as [DetachedFile[]];
    const due = found ?? [];
    const ready = due
      .slice(0, ctx.maxDeletions)
      .filter(
        (f) => keep(f) || (f.format === 'image' ? ctx.images : ctx.stream),
      );
    const result: TaskResult = {
      selected: ready.map((f) => f.key),
      deleted: [],
      failed: [],
      more: due.length > ctx.maxDeletions || ready.length < due.length,
    };
    if (ctx.dryRun) return result;
    for (const f of ready) {
      try {
        if (!keep(f)) {
          if (f.format === 'image') await ctx.images?.deleteFile(f.key);
          else await ctx.stream?.delete(f.key);
        }
        await deleteRow(ctx, f.key);
        result.deleted.push(f.key);
      } catch {
        result.failed.push(f.key);
      }
    }
    return result;
  },
};
