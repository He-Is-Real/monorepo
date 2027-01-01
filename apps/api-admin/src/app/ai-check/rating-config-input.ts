import { invalid } from './answers';
import { isStoryId } from '@heisreal/http';
import type { RatingSubject } from '@heisreal/rating-queue';
import type { ConfigInput } from './rating-configs.store';

const MAX_AREAS = 20;
const MAX_VERSION = 1_000_000_000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** One line ending, whatever the Admin's browser sends, so the same words always compare equal. */
const lines = (text: string) => text.replace(/\r\n?/g, '\n');

export function onlyFields(
  value: unknown,
  fields: string[],
  pointer: string,
): Record<string, unknown> {
  if (!isObject(value)) {
    throw invalid(pointer, 'invalid_body', 'A JSON object.');
  }
  // Named by position, not by the name sent: an error never quotes the request.
  if (Object.keys(value).some((k) => !fields.includes(k))) {
    throw invalid(
      pointer,
      'unknown_field',
      `Its fields are ${fields.join(', ')}.`,
    );
  }
  return value;
}

/** A whole number from `min`. */
function whole(value: unknown, min: number, pointer: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > MAX_VERSION
  ) {
    throw invalid(
      pointer,
      'invalid_version',
      `A whole number, ${min} or more.`,
    );
  }
  return value;
}

/** `SaveRatingConfig`'s body, checked; `version` is null for a draft. */
export function parseConfig(body: unknown): {
  version: number | null;
  input: ConfigInput;
} {
  const b = onlyFields(
    body,
    ['version', 'systemPrompt', 'areas', 'principlesVersion'],
    '',
  );
  const version =
    b['version'] === null ? null : whole(b['version'], 1, '/version');
  const prompt = b['systemPrompt'];
  if (typeof prompt !== 'string' || prompt.trim() === '') {
    throw invalid('/systemPrompt', 'required', 'The prompt is required.');
  }
  return {
    version,
    input: {
      systemPrompt: lines(prompt),
      areas: parseAreas(b['areas']),
      principlesVersion: whole(b['principlesVersion'], 0, '/principlesVersion'),
    },
  };
}

function parseAreas(raw: unknown): ConfigInput['areas'] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_AREAS) {
    throw invalid('/areas', 'invalid_areas', `1 to ${MAX_AREAS} areas.`);
  }
  const titles = new Set<string>();
  const keys = new Set<string>();
  return raw.map((value, i) => {
    const at = `/areas/${i}`;
    const area = onlyFields(value, ['key', 'title', 'guidance'], at);
    const { key, title, guidance } = area;
    if (typeof title !== 'string' || title.trim() === '') {
      throw invalid(`${at}/title`, 'required', 'Every area needs a title.');
    }
    const name = title.trim();
    if (titles.has(name.toLowerCase())) {
      throw invalid(
        `${at}/title`,
        'repeated_title',
        'Another area has this title.',
      );
    }
    titles.add(name.toLowerCase());
    if (typeof guidance !== 'string') {
      throw invalid(`${at}/guidance`, 'required', 'Required.');
    }
    if (key === undefined) return { title: name, guidance: lines(guidance) };
    if (typeof key !== 'string' || keys.has(key)) {
      throw invalid(
        `${at}/key`,
        'unknown_key',
        'An area’s own key, or none for a new area.',
      );
    }
    keys.add(key);
    return { key, title: name, guidance: lines(guidance) };
  });
}

/** The versions list's page: its size, and the version its rows are below (the cursor). */
export function parsePage(
  limit: unknown,
  cursor: unknown,
): { take: number; before: number | undefined } {
  const take = limit === undefined ? 20 : Number(limit);
  if (!Number.isInteger(take) || take < 1 || take > 50) {
    throw invalid('/limit', 'invalid_limit', 'limit is 1–50');
  }
  if (cursor === undefined) return { take, before: undefined };
  if (typeof cursor !== 'string' || !/^[1-9]\d{0,8}$/.test(cursor)) {
    throw invalid(
      '/cursor',
      'invalid_cursor',
      'The cursor isn’t one this service gave out',
    );
  }
  return { take, before: Number(cursor) };
}

/** What an Admin checks: a story or a test story. */
export function parseSubject(body: unknown): RatingSubject {
  const { subject } = onlyFields(body, ['subject'], '');
  const { kind, id } = onlyFields(subject, ['kind', 'id'], '/subject');
  if (kind !== 'story' && kind !== 'testStory') {
    throw invalid('/subject/kind', 'invalid_kind', 'story or testStory.');
  }
  if (typeof id !== 'string' || !isStoryId(id)) {
    throw invalid('/subject/id', 'invalid_id', 'The story’s id.');
  }
  return { kind, id };
}

/** Which test stories a test run takes. */
export function parseSet(body: unknown): 'working' | 'heldBack' {
  const { set } = onlyFields(body, ['set'], '');
  if (set !== 'working' && set !== 'heldBack') {
    throw invalid('/set', 'invalid_set', 'working or heldBack.');
  }
  return set;
}
