import {
  DatabaseQueryError,
  retryOnConflict,
  runQuery,
} from '@heisreal/database';
import type { RatingSubject } from '@heisreal/rating-queue';
import type { SurrealQueryable } from 'surrealdb';
import type { Scores } from './questions';
import type { RatingError } from './openrouter';

/** What the AI check reads of a story: nothing that says whose it is. */
export interface RatedStory {
  title: string;
  /** Its themes' names; one that has been deleted is left out. */
  themes: string[];
  /** A written story's text, or a recording's transcript. */
  words: string;
  /** The recording the words are of (a storyFile's id). */
  file?: string;
}

export interface RatingConfig {
  id: string;
  systemPrompt: string;
  areas: { key: string; title: string; guidance: string }[];
  model: string;
}

/**
 * Each field is named, so a test story's expected rating, its note and whether it is held back
 * can't reach the AI by accident.
 */
const WORDS = `LET $paragraphs = IF $s.primaryFormat = 'written' { NONE } ELSE { $transcript };
  RETURN IF $s = NONE { NONE } ELSE { {
    title: $s.title,
    themes: $s.themeRefs.map(|$t| $t.name).filter(|$n| $n != NONE),
    words: IF $s.primaryFormat = 'written' { $s.body }
      ELSE IF $paragraphs != NONE { array::join($paragraphs.text, '\\n\\n') },
    file: $file
  } };`;
const READ: Record<RatingSubject['kind'], string> = {
  story: `LET $s = (SELECT title, body, primaryFormat, themeRefs, mediaFile
      FROM ONLY type::record('story', $id));
    LET $file = IF $s.primaryFormat != 'written' { $s.mediaFile };
    LET $transcript = IF $file != NONE { (SELECT VALUE transcript FROM ONLY $file) };
    ${WORDS}`,
  testStory: `LET $s = (SELECT title, body, primaryFormat, themeRefs, transcript
      FROM ONLY type::record('ratingTestStory', $id));
    LET $file = NONE;
    LET $transcript = $s.transcript;
    ${WORDS}`,
};

/** The story to rate; `gone`, or `no_words` while a recording has no transcript. */
export async function readSubject(
  db: SurrealQueryable,
  { kind, id }: RatingSubject,
): Promise<RatedStory | 'gone' | 'no_words'> {
  const story = (await runQuery(db, READ[kind], { id })).at(-1) as
    (Omit<RatedStory, 'words'> & { words?: string }) | null | undefined;
  if (!story) return 'gone';
  if (!story.words) return 'no_words';
  return { ...story, words: story.words };
}

/** Configuration `id`, or the newest saved version. */
export async function readConfig(
  db: SurrealQueryable,
  id: string | undefined,
): Promise<RatingConfig | undefined> {
  const [found] = (await runQuery(
    db,
    `SELECT record::id(id) AS id, systemPrompt, areas, model, version FROM ${
      id === undefined
        ? 'ratingConfig WHERE version != NONE ORDER BY version DESC LIMIT 1'
        : `type::record('ratingConfig', $id)`
    }`,
    { id },
  )) as [RatingConfig[]];
  return found[0];
}

/** What is stored: whole scores or an error, never both. */
export interface Rating {
  id: string;
  subject: RatingSubject;
  file?: string;
  config: string;
  result: Scores | RatingError;
  tookMs: number;
}

/**
 * Stores a rating under its own id. `repeat`: that id is already stored, and stays as it is. `gone`:
 * its story or that story's person went meanwhile (storyRating_fence), so nothing is.
 */
export async function storeRating(
  db: SurrealQueryable,
  rating: Rating,
): Promise<'stored' | 'repeat' | 'gone'> {
  const { id, subject, file, config, result, tookMs } = rating;
  try {
    await retryOnConflict(
      () =>
        runQuery(
          db,
          `CREATE type::record('storyRating', $id) CONTENT object::extend({
             story: type::record($table, $subject), config: type::record('ratingConfig', $config),
             file: IF $file != NONE { type::record($file) }, tookMs: $tookMs }, $result) RETURN NONE`,
          {
            id,
            table: subject.kind === 'story' ? 'story' : 'ratingTestStory',
            subject: subject.id,
            file,
            config,
            tookMs,
            result: typeof result === 'string' ? { error: result } : result,
          },
        ),
      { record: `storyRating:${id}` },
    );
    return 'stored';
  } catch (err) {
    const message = err instanceof DatabaseQueryError ? err.message : '';
    if (message.includes('already exists')) return 'repeat';
    if (
      message.includes('a rating needs an existing story') ||
      message.includes('this row belongs to a person who')
    ) {
      return 'gone';
    }
    throw err;
  }
}
