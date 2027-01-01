import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import type { Surreal } from 'surrealdb';
import type { Area } from './rating-configs.store';

/** One rating or failed attempt, with the areas its configuration asked about. */
export interface RatingRow {
  id: string;
  at: string;
  main?: number | null;
  error?: string | null;
  areaScores?: Record<string, number> | null;
  subject: { kind: 'story' | 'testStory'; id: string };
  config: { id: string; version?: number | null; areas: Area[] };
}

/** The AI's ratings, one at a time. Only the rating job writes them. */
@Injectable()
export class RatingsStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * The rating, once it is made. Undefined too when it is of a held-back test story (AITS-8), or was
   * made with a draft and `drafts` (for an Admin) is false.
   */
  async byId(id: string, drafts: boolean): Promise<RatingRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT record::id(id) AS id, at, main, error, areaScores,
         { kind: IF type::is_record(story, 'story') { 'story' } ELSE { 'testStory' },
           id: record::id(story) } AS subject,
         { id: record::id(config), version: config.version, areas: config.areas } AS config
       FROM type::record('storyRating', $id)
       WHERE (type::is_record(story, 'story') OR story.heldBack = false)
         AND (config.version != NONE OR $drafts);`,
      { id, drafts },
    )) as [RatingRow[]];
    return rows[0];
  }
}
