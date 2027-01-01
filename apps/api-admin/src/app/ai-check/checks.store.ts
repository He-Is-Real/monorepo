import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import type { RatingSubject } from '@heisreal/rating-queue';
import type { Surreal } from 'surrealdb';

/** What is known of a story before the AI is asked to rate it. */
export interface CheckSubject {
  /** A story: whether it is waiting for review now. */
  waiting?: boolean;
  /** Its transcript, when it needs one and has none. */
  transcript?: 'coming' | 'unavailable' | null;
}

/** What may be sent to the AI check. */
@Injectable()
export class ChecksStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * The story or test story, if it may be checked. Undefined for one that isn't there, a story its
   * owner never sent (nobody has agreed to those words going anywhere), and a held-back test story.
   */
  async subject({
    kind,
    id,
  }: RatingSubject): Promise<CheckSubject | undefined> {
    const [rows] = (await runQuery(
      this.db,
      kind === 'story'
        ? `SELECT fn::story::transcript_state($this) AS transcript,
               currentStatus.status = 'pending' AS waiting
             FROM type::record('story', $id) WHERE currentStatus != NONE;`
        : `SELECT IF primaryFormat != 'written' AND transcript = NONE { 'unavailable' } AS transcript
             FROM type::record('ratingTestStory', $id) WHERE heldBack = false;`,
      { id },
    )) as [CheckSubject[]];
    return rows[0];
  }

  /** The ids of a test run's stories: the working ones, or those held back for the final check. */
  async testStories(heldBack: boolean): Promise<string[]> {
    const [ids] = (await runQuery(
      this.db,
      `SELECT VALUE record::id(id) FROM ratingTestStory WHERE heldBack = $heldBack;`,
      { heldBack },
    )) as [string[]];
    return ids;
  }
}
