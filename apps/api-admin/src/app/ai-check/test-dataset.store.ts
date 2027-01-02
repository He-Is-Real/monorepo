import { Inject, Injectable } from '@nestjs/common';
import {
  requireWritten,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import { RecordId, type Surreal } from 'surrealdb';
import { sameWordsAs } from './rating-configs.store';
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

/** One rating of a test story, or a failed attempt, under its saved version. */
export interface PastRatingRow {
  id: string;
  at: string;
  configVersion: number;
  main?: number | null;
  error?: string | null;
}

const ROW = `record::id(id) AS id, title, primaryFormat, expected, expectedNote, heldBack, version,
  changedAt, changedBy.clerkUserId AS changedByClerkId`;

/** Why a save changed nothing. */
const REFUSALS = ['not_found', 'stale', 'upside_down'] as const;
export type SaveTestStoryRefusal = (typeof REFUSALS)[number];

/**
 * The AI Test Dataset: every test story with what we expect of it, which staff may change. The
 * database refuses a change to anything else. Of a story kept back for the final check no rating is
 * read here (REQ-AIC-008).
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
   * The story's ratings with saved versions, newest first. One made with a draft that was then saved
   * unchanged is its version's, as in the test results (SAME_CONFIGS). `heldBack`, before any rating
   * is looked for, when it is kept back for the final check; undefined when there is no such story.
   */
  async ratings(id: string): Promise<PastRatingRow[] | 'heldBack' | undefined> {
    const story = new RecordId('ratingTestStory', id);
    const [flags] = (await runQuery(
      this.db,
      `SELECT VALUE heldBack FROM $story;`,
      { story },
    )) as [boolean[]];
    if (!flags.length) return undefined;
    if (flags[0]) return 'heldBack';
    const answers = await runQuery(
      this.db,
      `LET $saved = (SELECT version, systemPrompt, areas, model, principles FROM ratingConfig
         WHERE version != NONE ORDER BY version);
       SELECT * FROM (SELECT record::id(id) AS id, at, main, error,
           config.version ?? (SELECT VALUE version FROM $saved
             WHERE ${sameWordsAs('$parent.config')})[0] AS configVersion
         FROM storyRating WHERE story = $story)
         WHERE configVersion != NONE ORDER BY at DESC, id DESC;`,
      { story },
    );
    return answers.at(-1) as PastRatingRow[];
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
