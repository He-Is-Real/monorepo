import { runQuery } from '@heisreal/database';
import type { BunnyCaptions } from '@heisreal/story-cards/captions';
import {
  deleteUnreadCaptions,
  syncStoryCaptions,
} from '@heisreal/story-cards/captions-store';
import type { SurrealQueryable } from 'surrealdb';

/**
 * A media job's answer can take a published story off the site or put it back (the database's
 * fn::story::check_files: hiddenBySystem, shownBySystem, fileUnusable), so its captions at Bunny
 * follow (TC13: there only while the story is published; story-cards captions.ts). The file's
 * story is read before and after the job's write; when it was or is published, Bunny's captions
 * are put right after the write. The writer's login reads a story's status entry only while it
 * is approved (anything else reads as not published), which is all this needs.
 */
const STORY_OF_VIDEO_SQL = `
  LET $f = (SELECT story FROM ONLY type::record('storyFile', $video));
  RETURN IF $f != NONE AND record::exists($f.story) {
    (SELECT <string> record::id(id) AS id, currentStatus.status = 'approved' AS published
      FROM ONLY $f.story)
  };`;

interface StoryState {
  id: string;
  published: boolean;
}

/** The story using `video`; null when none does, `unread` when the database didn't answer. */
async function storyOfVideo(
  db: SurrealQueryable,
  video: string,
): Promise<StoryState | null | 'unread'> {
  try {
    const row = (await runQuery(db, STORY_OF_VIDEO_SQL, { video })).at(-1) as
      StoryState | null | undefined;
    return row && typeof row.id === 'string' ? row : null;
  } catch {
    return 'unread';
  }
}

/**
 * Runs a job's write (`work`), then puts the captions of the story using `video` right at Bunny
 * if it was or now is published. A refused or failed write throws as before, with nothing done
 * at Bunny; the captions step itself never throws (a failure is an ERROR line: TC15 B).
 *
 * The job's write may have hidden the story, so when the story can't be read `video`'s captions
 * are deleted (TC18 A), unless the read after the write found it published.
 */
export async function withCaptions<T>(
  db: SurrealQueryable,
  captions: BunnyCaptions | null,
  video: string,
  work: () => Promise<T>,
): Promise<T> {
  if (!captions) return work();
  const before = await storyOfVideo(db, video);
  const result = await work();
  const after = await storyOfVideo(db, video);
  const reads = [after, before];
  const unread = reads.includes('unread');
  const stories = reads.filter((r) => r !== null && r !== 'unread');
  const story = stories[0];
  if (story && (unread || stories.some((r) => r.published))) {
    // One unread side may have been published: the sync reads the story again itself.
    const published = after !== 'unread' && after?.published;
    await syncStoryCaptions(
      db,
      captions,
      story.id,
      'media_job',
      published ? null : video,
    );
  } else if (unread) {
    // Which story it is isn't known: deleted, an ERROR line, and the nightly run puts it right.
    await deleteUnreadCaptions(captions, video, 'media_job');
  }
  return result;
}
