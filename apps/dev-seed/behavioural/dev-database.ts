import type { Surreal } from 'surrealdb';
import { CAPTIONS_STORY } from '../src/app/dataset';
import { within } from '../src/dev-viewer';

// What the developer tests read from dev's database, through the read-only session of
// src/dev-viewer.ts.

/**
 * How many transcript paragraphs dev has stored on this video's file, or `null` while the story
 * has no file for the video.
 */
export async function storedParagraphs(
  db: Surreal,
  storyId: string,
  videoId: string,
): Promise<number | null> {
  const [rows] = await within(
    db.query<[{ paragraphs: number }[]]>(
      `SELECT array::len(transcript ?? []) AS paragraphs FROM type::record('storyFile', $video)
        WHERE story = type::record('story', $story);`,
      { video: videoId, story: storyId },
    ),
    "reading the story's file on dev",
  );
  return rows[0]?.paragraphs ?? null;
}

/**
 * The captions language dev has stored on this video's file (TC16: `storyFile.captions`), or
 * `null` while it has none.
 */
export async function storedCaptionsLanguage(
  db: Surreal,
  storyId: string,
  videoId: string,
): Promise<string | null> {
  const [rows] = await within(
    db.query<[{ language?: string }[]]>(
      `SELECT captions.language AS language FROM type::record('storyFile', $video)
        WHERE story = type::record('story', $story);`,
      { video: videoId, story: storyId },
    ),
    "reading the story's captions on dev",
  );
  return rows[0]?.language ?? null;
}

/** When dev's dummy stories were last made: it moves on every reset, which makes them afresh. */
export async function lastReset(db: Surreal): Promise<string> {
  const [at] = await within(
    db.query<[string | Date | null]>(
      `SELECT VALUE createdAt FROM ONLY type::record('story', $story);`,
      { story: CAPTIONS_STORY },
    ),
    'reading when dev was last reset',
  );
  return String(at);
}
