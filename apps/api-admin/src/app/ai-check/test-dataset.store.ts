import { Inject, Injectable } from '@nestjs/common';
import {
  requireWritten,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import { RecordId, type Surreal } from 'surrealdb';
import type { TestStoryPatch } from './test-dataset-input';
import type { TestStoryRow } from './test-stories.store';

/** A test story as the dataset lists it, one kept back for the final check included (AITD-5). */
export interface DatasetRow extends TestStoryRow {
  heldBack: boolean;
  version: number;
  /** Both missing until somebody saves it on the site. */
  changedAt?: string | null;
  /** The Clerk id of who saved it last; none once their account is deleted. */
  changedByClerkId?: string | null;
}

/** One of them with its words: `body` for a written one, `transcript` for the others. */
export interface DatasetStoryRow extends DatasetRow {
  body?: string | null;
  transcript?: { startMs: number; text: string }[] | null;
}

const ROW = `record::id(id) AS id, title, primaryFormat, expected, expectedNote, heldBack, version,
  changedAt, changedBy.clerkUserId AS changedByClerkId`;

/** Why a save changed nothing. */
const REFUSALS = ['not_found', 'stale', 'upside_down'] as const;
export type SaveTestStoryRefusal = (typeof REFUSALS)[number];

/**
 * The AI Test Dataset: every test story with what we expect of it, which staff may change. The
 * database refuses a change to anything else. No rating is read here.
 */
@Injectable()
export class TestDatasetStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  async all(): Promise<DatasetRow[]> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${ROW} FROM ratingTestStory ORDER BY id;`,
    )) as [DatasetRow[]];
    return rows;
  }

  async byId(id: string): Promise<DatasetStoryRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${ROW}, body, transcript FROM $story;`,
      { story: new RecordId('ratingTestStory', id) },
    )) as [DatasetStoryRow[]];
    return rows[0];
  }

  /**
   * Saves `patch` at `version`, naming `user`; answers the new version. Of two people saving at
   * once, the later one's retry finds the new version: `stale`.
   */
  async save(
    id: string,
    version: number,
    patch: TestStoryPatch,
    user: RecordId,
  ): Promise<{ version: number } | SaveTestStoryRefusal> {
    try {
      const results = await retryOnConflict(
        () =>
          runQuery(this.db, SAVE_SQL, {
            story: new RecordId('ratingTestStory', id),
            version,
            patch,
            user,
          }),
        { record: 'ratingTestStory' },
      );
      // The UPDATE's; COMMIT is last.
      return requireWritten<{ version: number }>(results.at(-2), 'test story');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const why = REFUSALS.find((r) => message.includes(`test_story:${r}`));
      if (why) return why;
      throw err;
    }
  }
}

// The range is checked here, where the end a patch leaves out is known.
const SAVE_SQL = `BEGIN TRANSACTION;
  LET $now = (SELECT version, expected FROM ONLY $story);
  IF $now = NONE { THROW 'test_story:not_found' };
  IF $now.version != $version { THROW 'test_story:stale' };
  IF ($patch.expected.min ?? $now.expected.min) > ($patch.expected.max ?? $now.expected.max) {
    THROW 'test_story:upside_down'
  };
  UPDATE ONLY $story MERGE object::extend($patch, { changedBy: $user }) RETURN version;
  COMMIT TRANSACTION;`;
