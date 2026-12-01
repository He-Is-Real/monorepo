import { HttpStatus } from '@nestjs/common';
import {
  DatabaseQueryError,
  runQuery,
  WriteNotAppliedError,
} from '@heisreal/database';
import { ProblemException } from '@heisreal/http';
import {
  FAVOURITES_SQL,
  type MediaUrls,
  type StorySummary,
  type SummaryRow,
  toSummary,
} from '@heisreal/story-cards';
import type { SurrealQueryable } from 'surrealdb';
import { agreementRefusalOf } from '../account/agreements';
import { encodeCursor, type FavouritesQuery } from './favourites.query';

/** The contract's page of `StorySummary` cards. */
export interface FavouritesPage {
  data: StorySummary[];
  nextCursor: string | null;
}

/** `404 story_not_found`: only a story that is public now can be hearted. */
export const notPublic = () =>
  new ProblemException(
    HttpStatus.NOT_FOUND,
    'story_not_found',
    'Not found',
    'Only a story that is public now can be hearted.',
  );

/**
 * The person's hearts, in their own database session, where the `favourite` table shows them
 * their own rows and nobody else's.
 */
export class FavouritesStore {
  constructor(
    private readonly person: SurrealQueryable,
    private readonly urls: MediaUrls,
  ) {}

  /** The hearts asked for, newest first, with their public cards in the same order. */
  async read(query: FavouritesQuery): Promise<FavouritesPage> {
    const among = query.kind === 'among' ? query.storyIds : null;
    const after = query.kind === 'page' ? query.after : null;
    const take =
      query.kind === 'page' ? query.limit + 1 : query.storyIds.length;
    const results = await runQuery(this.person, FAVOURITES_SQL, {
      ids: among ?? undefined,
      after: after ?? undefined,
      take,
      show: query.kind === 'page' ? query.limit : take,
    });
    const { hearts, cards } = results.at(-1) as {
      hearts: { id: string; story: string }[];
      cards: SummaryRow[];
    };
    const byId = new Map(cards.map((c) => [c.id, c]));
    const shown = query.kind === 'page' ? hearts.slice(0, query.limit) : hearts;
    const data = shown.flatMap((h) => {
      const card = byId.get(h.story);
      return card ? [toSummary(card, this.urls)] : [];
    });
    const last = shown.at(-1);
    return {
      data,
      nextCursor:
        query.kind === 'page' && hearts.length > query.limit && last
          ? encodeCursor(last.id)
          : null,
    };
  }

  /** Hearts a story. Idempotent: a heart already there is left as it is. */
  async add(storyId: string): Promise<void> {
    try {
      const results = await runQuery(
        this.person,
        `LET $s = type::record('story', $id);
             IF (SELECT VALUE id FROM favourite WHERE person = $auth.id AND story = $s) = [] {
               CREATE favourite:ulid() SET person = $auth.id, story = $s RETURN NONE;
             };
             SELECT VALUE id FROM favourite WHERE person = $auth.id AND story = $s;`,
        { id: storyId },
      );
      // A create the permissions refused is an empty result, not an error (a quirk of the service logins' permissions).
      if ((results.at(-1) as unknown[]).length !== 1)
        throw new WriteNotAppliedError('favourite');
    } catch (err) {
      // Two requests hearting the same story at once: the other one made it.
      if (
        err instanceof DatabaseQueryError &&
        err.message.includes('favourite_unique')
      )
        return;
      throw problemOf(err);
    }
  }

  /** Takes the person's heart off a story, if there is one. */
  async remove(storyId: string): Promise<void> {
    await runQuery(
      this.person,
      `DELETE favourite WHERE person = $auth.id AND story = type::record('story', $id)`,
      { id: storyId },
    );
  }
}

/** The database's refusals as the contract's problems; anything else stays a 500. */
function problemOf(err: unknown): unknown {
  if (!(err instanceof DatabaseQueryError)) return err;
  // Plan 4e: a heart needs the latest terms of use (403 terms_agreement_required).
  const refusal = agreementRefusalOf(err);
  if (refusal) return refusal;
  if (err.message.includes('favourite_not_published')) return notPublic();
  return err;
}
