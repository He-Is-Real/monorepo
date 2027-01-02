import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import { judge, type Verdict } from '@heisreal/rating-outcome';
import { RecordId, type Surreal } from 'surrealdb';
import { type Area, SAME_CONFIGS } from './rating-configs.store';
import { newestRun, type Run, type RunSummary, summarise } from './test-run';

export interface TestStoryRow {
  id: string;
  title: string;
  primaryFormat: string;
  expected: { min: number; max: number };
  expectedNote: string;
}

/** One rating a test run made. */
export interface RunRatingRow {
  id: string;
  story: string;
  at: string;
  main?: number | null;
  error?: string | null;
  areaScores?: Record<string, number> | null;
}

export interface TestResults {
  areas: Area[];
  run: Run | null;
  /** How many working test stories were saved on the site since that run started; 0 with no run. */
  changedSinceRun: number;
  data: (TestStoryRow & Verdict & { rating?: RunRatingRow })[];
  summary: RunSummary;
  finalCheck: { run: Run; summary: RunSummary } | null;
}

/**
 * The AI check's test stories and how a configuration did on them. This is the only code that reads
 * a rating of a story held back for the final check, and it gives counts alone (AITS-8).
 */
@Injectable()
export class TestStoriesStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * The newest test run and final check of a configuration; undefined when there is no such one, or
   * it is a draft and `drafts` (for an Admin) is false.
   */
  async results(
    configId: string,
    drafts: boolean,
  ): Promise<TestResults | undefined> {
    const answers = await runQuery(
      this.db,
      `BEGIN TRANSACTION; ${SAME_CONFIGS}
       LET $stories = (SELECT VALUE id FROM ratingTestStory);
       IF $c != NONE { { version: $c.version, areas: $c.areas } };
       SELECT record::id(id) AS id, title, primaryFormat, expected, expectedNote, changedAt
         FROM ratingTestStory WHERE heldBack = false ORDER BY id;
       SELECT record::id(id) AS id, expected FROM ratingTestStory WHERE heldBack = true;
       SELECT record::id(id) AS id, record::id(story) AS story, at, main, error, areaScores
         FROM storyRating WHERE story INSIDE $stories AND config INSIDE $same;
       COMMIT TRANSACTION;`,
      { config: new RecordId('ratingConfig', configId) },
    );
    const [config, working, heldBack, ratings] = answers.slice(-5, -1) as [
      { version?: number | null; areas: Area[] } | null | undefined,
      (TestStoryRow & { changedAt?: string | null })[],
      Pick<TestStoryRow, 'id' | 'expected'>[],
      RunRatingRow[],
    ];
    if (!config || !(config.version || drafts)) return undefined;
    const now = Date.now();
    const test = newestRun(working, ratings, now);
    const final = newestRun(heldBack, ratings, now);
    return {
      areas: config.areas,
      run: test?.run ?? null,
      changedSinceRun: test
        ? working.filter(
            (s) =>
              s.changedAt &&
              new Date(s.changedAt) > new Date(test.run.startedAt),
          ).length
        : 0,
      data: working.map(({ changedAt: _, ...s }) => {
        const rating = test?.ratings.get(s.id);
        return { ...s, rating, ...judge(s.expected, rating?.main) };
      }),
      summary: summarise(working, test),
      finalCheck: final && {
        run: final.run,
        summary: summarise(heldBack, final),
      },
    };
  }

  /** Which of these configurations have been through a test run, by the same rule as `results`. */
  async tested(configIds: string[]): Promise<Set<string>> {
    const found = await Promise.all(
      configIds.map(async (id) => {
        const answers = await runQuery(
          this.db,
          `${SAME_CONFIGS}
           LET $stories = (SELECT VALUE id FROM ratingTestStory WHERE heldBack = false);
           SELECT record::id(id) AS id, record::id(story) AS story FROM storyRating
             WHERE story INSIDE $stories AND config INSIDE $same;`,
          { config: new RecordId('ratingConfig', id) },
        );
        const ratings = answers.at(-1) as RunRatingRow[];
        const stories = [...new Set(ratings.map((r) => r.story))];
        return newestRun(
          stories.map((s) => ({ id: s })),
          ratings,
          Date.now(),
        )
          ? [id]
          : [];
      }),
    );
    return new Set(found.flat());
  }
}
