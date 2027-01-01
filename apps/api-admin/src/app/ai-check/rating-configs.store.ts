import { Inject, Injectable } from '@nestjs/common';
import {
  requireWritten,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import { CURRENT_RATING_MODEL } from '@heisreal/rating-queue';
import type { RecordId, Surreal } from 'surrealdb';

/** One thing the AI scores. `key` names its score in a rating and outlives a change of title. */
export interface Area {
  key: string;
  title: string;
  guidance: string;
}

/** What an Admin sends: an area not saved before has no key yet. */
export interface ConfigInput {
  systemPrompt: string;
  areas: (Omit<Area, 'key'> & { key?: string })[];
  principlesVersion: number;
}

/** A configuration as listed. `version` is missing on a draft. */
export interface ConfigSummaryRow {
  id: string;
  version?: number | null;
  at: string;
  principlesVersion: number;
  /** The Clerk id of who saved it; none once their account is deleted. */
  savedByClerkId?: string | null;
}

export interface ConfigRow extends ConfigSummaryRow {
  systemPrompt: string;
  areas: Area[];
  model: string;
}

const SUMMARY = `record::id(id) AS id, version, at, record::id(principles) AS principlesVersion,
  savedBy.clerkUserId AS savedByClerkId`;
const FULL = `${SUMMARY}, systemPrompt, areas, model`;

/**
 * `$same`: the configuration `$config` and, for a saved version, every draft with the same words.
 * So a draft that is tested and then saved keeps its results.
 */
export const SAME_CONFIGS = `
  LET $c = (SELECT * FROM ONLY $config);
  LET $same = (SELECT VALUE id FROM ratingConfig WHERE id = $c.id OR ($c.version != NONE
    AND version = NONE AND systemPrompt = $c.systemPrompt AND areas = $c.areas
    AND model = $c.model AND principles = $c.principles));`;

/** Why a configuration was not saved. */
export type SaveRefusal =
  'changed' | 'unknown_principles' | { unknownKey: number };

/**
 * The AI check's configurations: saved versions, numbered from 1, and the drafts Admins have tested,
 * which have no number. A row never changes, whoever asks (the database refuses it).
 */
@Injectable()
export class RatingConfigsStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Up to `take` saved versions below `before`, newest first. */
  async versions(
    before: number | undefined,
    take: number,
  ): Promise<ConfigSummaryRow[]> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${SUMMARY} FROM ratingConfig
         WHERE version != NONE AND ($before = NONE OR version < $before)
         ORDER BY version DESC LIMIT $take;`,
      { before, take },
    )) as [ConfigSummaryRow[]];
    return rows;
  }

  /** The configuration in use: the highest version. */
  async inUse(): Promise<ConfigRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${FULL} FROM ratingConfig WHERE version != NONE
         ORDER BY version DESC LIMIT 1;`,
    )) as [ConfigRow[]];
    return rows[0];
  }

  /** The newest story rated with a saved version: what the map opens on. Never a test story. */
  async lastCheckedStory(): Promise<string | null> {
    const [ids] = (await runQuery(
      this.db,
      `SELECT VALUE record::id(story) FROM (SELECT story, at FROM storyRating
         WHERE type::is_record(story, 'story') AND config.version != NONE
         ORDER BY at DESC LIMIT 1);`,
    )) as [string[]];
    return ids[0] ?? null;
  }

  /** One configuration. A draft only with `drafts`, for an Admin: to anyone else it isn't there. */
  async byId(id: string, drafts: boolean): Promise<ConfigRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${FULL} FROM type::record('ratingConfig', $id)
         WHERE version != NONE OR $drafts;`,
      { id, drafts },
    )) as [ConfigRow[]];
    return rows[0];
  }

  /** `user`'s newest draft made after `since` that has a rating or a failed one. */
  async testedDraft(
    user: RecordId,
    since: string,
  ): Promise<ConfigRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${FULL} FROM ratingConfig WHERE version = NONE AND savedBy = $user
         AND at > <datetime> $since
         AND id INSIDE (SELECT VALUE config FROM storyRating WHERE config.version = NONE)
         ORDER BY at DESC LIMIT 1;`,
      { user, since },
    )) as [ConfigRow[]];
    return rows[0];
  }

  private async newestDraft(user: RecordId): Promise<ConfigRow | undefined> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT ${FULL} FROM ratingConfig WHERE version = NONE AND savedBy = $user
         ORDER BY at DESC LIMIT 1;`,
      { user },
    )) as [ConfigRow[]];
    return rows[0];
  }

  /**
   * Saves `input` as version `version`, which must be one after the newest, or stores it as a draft
   * (`null`). A draft the same as `user`'s newest answers that one (`created: false`).
   */
  async save(
    input: ConfigInput,
    version: number | null,
    user: RecordId,
  ): Promise<{ id: string; created: boolean } | SaveRefusal> {
    const [known, principles] = (await runQuery(
      this.db,
      `array::distinct(array::flatten(SELECT VALUE areas.key FROM ratingConfig));
       record::exists(type::record('sharingPrinciples', $principles));`,
      { principles: input.principlesVersion },
    )) as [string[], boolean];
    if (!principles) return 'unknown_principles';
    const unknownKey = input.areas.findIndex(
      (a) => a.key !== undefined && !known.includes(a.key),
    );
    if (unknownKey >= 0) return { unknownKey };
    const areas = withKeys(input.areas);
    if (version === null) {
      const draft = await this.newestDraft(user);
      if (draft && sameWords(draft, input, areas)) {
        return { id: draft.id, created: false };
      }
    }
    try {
      const results = await retryOnConflict(
        () =>
          runQuery(this.db, SAVE_SQL, {
            version: version ?? undefined,
            systemPrompt: input.systemPrompt,
            areas,
            model: CURRENT_RATING_MODEL,
            principles: input.principlesVersion,
            user,
          }),
        { record: 'ratingConfig' },
      );
      const id = requireWritten<string>(results.at(-2), 'AI configuration');
      return { id, created: true };
    } catch (err) {
      if (isNumberTaken(err)) return 'changed';
      throw err;
    }
  }
}

const SAVE_SQL = `BEGIN TRANSACTION;
  IF $version != NONE {
    LET $newest = (SELECT VALUE version FROM ratingConfig WHERE version != NONE
      ORDER BY version DESC LIMIT 1)[0] ?? 0;
    IF $version != $newest + 1 { THROW 'rating_config:changed' };
  };
  LET $row = (CREATE ONLY type::record('ratingConfig', rand::ulid()) CONTENT {
    version: $version, systemPrompt: $systemPrompt, areas: $areas, model: $model,
    principles: type::record('sharingPrinciples', $principles), savedBy: $user } RETURN id);
  IF $row = NONE { [] } ELSE { [record::id($row.id)] };
  COMMIT TRANSACTION;`;

/** Not the next number, or another Admin took it at the same moment (the version's unique index). */
function isNumberTaken(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('rating_config:changed') ||
    (message.includes('ratingConfig_version') &&
      message.includes('already contains'))
  );
}

/**
 * Gives each new area a key made from its title, never one another area of this configuration has.
 * The same areas always get the same keys, so a draft and the version saved from it match.
 */
function withKeys(areas: ConfigInput['areas']): Area[] {
  const taken = new Set(areas.flatMap((a) => a.key ?? []));
  return areas.map(({ key, title, guidance }) => {
    if (key !== undefined) return { key, title, guidance };
    const base =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'area';
    let made = base;
    for (let n = 2; taken.has(made); n++) made = `${base}-${n}`;
    taken.add(made);
    return { key: made, title, guidance };
  });
}

const sameWords = (row: ConfigRow, input: ConfigInput, areas: Area[]) =>
  row.systemPrompt === input.systemPrompt &&
  row.principlesVersion === input.principlesVersion &&
  row.model === CURRENT_RATING_MODEL &&
  row.areas.length === areas.length &&
  row.areas.every(
    (a, i) =>
      a.key === areas[i].key &&
      a.title === areas[i].title &&
      a.guidance === areas[i].guidance,
  );
