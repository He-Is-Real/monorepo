import type { StorageZone } from '@heisreal/story-cards/upload-signing';
import type { SurrealQueryable } from 'surrealdb';
import type { StoryFixture } from './dataset';
import type { BunnyMedia } from './media';
import { putBackMissingPictures, putPictures } from './pictures';
import type { SeedVars } from './plan';
import { reset, type SeedSummary } from './seed';

/**
 * The whole reset, the pictures at Bunny and the database. Its error says which part failed.
 *
 * The pictures go first, so a failure at Bunny stops it before the database changes. They are
 * checked again after the commit: until then their folders may be on the deletion queue, so the
 * nightly housekeeping or an Admin's Delete can remove one just copied. A delete that reaches Bunny
 * after this check still removes a picture; the next reset puts it back.
 */
export async function resetWithPictures(
  db: SurrealQueryable,
  zone: StorageZone,
  stories: readonly StoryFixture[],
  media: BunnyMedia,
  vars: SeedVars,
): Promise<SeedSummary> {
  await during('the database reset did not run', () =>
    putPictures(zone, stories, media),
  );
  const summary = await during(
    'the database reset failed, or its answer was lost',
    () => reset(db, vars),
  );
  // risk: RISK-016 (a delete that reaches Bunny after this still removes a picture)
  await during(
    'the database was reset, but a story’s picture may be missing, so reset again',
    () => putBackMissingPictures(zone, stories, media),
  );
  return summary;
}

async function during<T>(state: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    throw new Error(`${state}: ${(err as Error).message}`);
  }
}
