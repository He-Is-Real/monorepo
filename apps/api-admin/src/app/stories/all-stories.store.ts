import { Inject, Injectable } from '@nestjs/common';
import {
  ALL_STORIES_LIST_SQL,
  ALL_STORIES_SUMMARY,
  OWNER_FILE_FIELDS,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import type { Surreal } from 'surrealdb';

/** One story, everything an admin reads of it, and its status log, oldest first. */
const ONE_SQL = `
  LET $s = type::record('story', $id);
  SELECT ${ALL_STORIES_SUMMARY}, description, body, bylineName,
    themeRefs.map(|$t| { id: record::id($t), name: $t.name }) AS themes, ${OWNER_FILE_FIELDS},
    IF socialMediaSharingConsent != NONE { record::id(socialMediaSharingConsent) } AS sharingVersion,
    socialMediaSharingConsentAgreedAt AS sharingAt
  FROM $s;
  SELECT record::id(id) AS id, status, actor, IF by != NONE { record::id(by) } AS by, comment,
    storyVersion, at, publishedAt, hiddenReason
  FROM storyStatusLog WHERE story = $s ORDER BY at ASC, id ASC;`;

type Opt<T> = T | null | undefined;

export interface SummaryRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  primaryFormat: string;
  submitter: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface DetailRow extends SummaryRow {
  description: string;
  body?: Opt<string>;
  bylineName?: Opt<string>;
  themes: { id: string; name?: Opt<string> }[];
  media?: Opt<
    {
      format: 'video' | 'audio';
      bunnyVideoId?: Opt<string>;
      thumbnailPath?: Opt<string>;
      width?: Opt<number>;
      height?: Opt<number>;
      durationSeconds?: Opt<number>;
      processing?: Opt<string>;
    }[]
  >;
  image?: Opt<{
    path: string;
    width: number;
    height: number;
    processing?: Opt<string>;
  }>;
  sharingVersion?: Opt<number>;
  sharingAt?: Opt<string>;
}

export interface EntryRow {
  id: string;
  status: string;
  actor: string;
  by?: Opt<string>;
  comment?: Opt<string>;
  storyVersion: number;
  at: string;
  publishedAt?: Opt<string>;
  hiddenReason?: Opt<string>;
}

/**
 * Every story in every status, drafts included, read-only: api-admin's login reads every story
 * (schema-04-stories.surql, story's permissions).
 */
@Injectable()
export class AllStoriesStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Up to `take` stories after `after` ([createdAt, id]), newest first. */
  async list(
    after: [string, string] | undefined,
    take: number,
  ): Promise<SummaryRow[]> {
    const results = await runQuery(this.db, ALL_STORIES_LIST_SQL, {
      after,
      take,
    });
    return (results.at(-1) ?? []) as SummaryRow[];
  }

  /** The story and its status log; undefined when there is no such story. */
  async get(
    id: string,
  ): Promise<{ story: DetailRow; log: EntryRow[] } | undefined> {
    const results = await runQuery(this.db, ONE_SQL, { id });
    const [rows, log] = results.slice(-2) as [DetailRow[], EntryRow[]];
    return rows[0] ? { story: rows[0], log } : undefined;
  }
}
