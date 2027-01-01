import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import type { Surreal } from 'surrealdb';
import type { RatingFacts } from './ai-check-state';
import type { RatingRow } from './ratings.store';

/**
 * What the database knows about a story's rating (RatingFacts), for a query where `$story` is the
 * story and `$entry` its current status entry. Only ratings made with a saved version count, and only
 * since the story last entered "Waiting for review": an older one is of an earlier sending. A rating is
 * timed when it is stored, so one asked for just before the story was sent again and stored after
 * counts until the new sending's own rating lands. With
 * `until`, a SurrealQL time, ratings made after it are left out.
 */
export const ratingFacts = (until?: string) => `{
  LET $since = array::max(SELECT VALUE at FROM storyStatusLog WITH INDEX storyStatusLog_story
    WHERE story = $story AND action IN ['sent', 'returnedToQueue']);
  LET $file = $story.mediaFile;
  {
    rating: array::last(SELECT main, error, at, id FROM storyRating
      WHERE story = $story AND at >= $since ${until ? `AND at <= ${until}` : ''}
        AND config.version != NONE ORDER BY at ASC, id ASC),
    waiting: $entry.status = 'pending',
    transcript: fn::story::transcript_state($story.*),
    readyAt: array::max([$since, IF $file != NONE {
      array::max(SELECT VALUE doneAt FROM mediaJob WITH INDEX mediaJob_file
        WHERE file = $file AND kind = 'transcribe' AND doneAt != NONE) }].filter(|$t| $t != NONE))
  }
}`;

/** A story's ratings, for the moderators' pages. */
@Injectable()
export class StoryRatingsStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** What its state is worked out from, and every rating of it with a saved version, newest first. */
  async story(
    id: string,
  ): Promise<{ facts: RatingFacts; runs: Omit<RatingRow, 'subject'>[] }> {
    const answers = await runQuery(
      this.db,
      `BEGIN TRANSACTION;
       LET $story = type::record('story', $id);
       LET $entry = $story.currentStatus;
       ${ratingFacts()};
       SELECT record::id(id) AS id, at, main, error, areaScores,
         { id: record::id(config), version: config.version, areas: config.areas } AS config
       FROM storyRating WHERE story = $story AND config.version != NONE ORDER BY at DESC, id DESC;
       COMMIT TRANSACTION;`,
      { id },
    );
    const [facts, runs] = answers.slice(-3, -1) as [
      RatingFacts,
      Omit<RatingRow, 'subject'>[],
    ];
    return { facts, runs };
  }
}
