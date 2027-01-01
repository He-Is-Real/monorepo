/**
 * What the two private files must hold: the database's own rules (libs/database/schema,
 * schema-07-ai-check.surql and fn::transcript::valid), checked before anything is uploaded or reset.
 *
 * A problem names a test story by its id (or its place, when the id itself is wrong), the field and the
 * rule, and never quotes what is there: these messages are logged. That includes an unexpected field's
 * name, which could be anything.
 */
const MAX = {
  title: 140,
  body: 50_000,
  paragraph: 10_000,
  paragraphs: 2532,
  transcript: 200_000,
} as const;

const TEST_STORY_ID = /^ts\d{3,6}$/;

/** A field's rule, or undefined when the value keeps it. */
type Rule = (value: unknown) => string | undefined;
type Fields = Record<string, Rule>;

const rule =
  (ok: (value: unknown) => boolean, words: string): Rule =>
  (value) =>
    ok(value) ? undefined : words;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Characters as the database counts them, not UTF-16 units. */
const length = (v: string) => [...v].length;
const isText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
const isScore = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100;

const text = rule(isText, 'is text, and not blank');
const optional =
  (check: Rule): Rule =>
  (v) =>
    v === undefined ? undefined : check(v);

/** Each field's problem, and whether there is a field that isn't one of them. */
function fieldProblems(value: unknown, fields: Fields): string[] {
  if (!isObject(value)) return ["isn't an object"];
  const problems = Object.entries(fields).flatMap(([name, check]) => {
    const broken = check(value[name]);
    return broken ? [`${name} ${broken}`] : [];
  });
  if (Object.keys(value).some((name) => !Object.hasOwn(fields, name)))
    problems.push(`has a field other than ${Object.keys(fields).join(', ')}`);
  return problems;
}

const isTranscript = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= MAX.paragraphs &&
  v.every(isParagraph) &&
  v.every((p, i) => i === 0 || p.startMs > v[i - 1].startMs) &&
  v.reduce((sum, p) => sum + length(p.text), 0) <= MAX.transcript;

const isParagraph = (p: unknown): p is { startMs: number; text: string } =>
  isObject(p) &&
  Object.keys(p).sort().join() === 'startMs,text' &&
  Number.isInteger(p['startMs']) &&
  (p['startMs'] as number) >= 0 &&
  isText(p['text']) &&
  length(p['text']) <= MAX.paragraph &&
  !/[\r\n]/.test(p['text']);

const isRange = (v: unknown): boolean =>
  isObject(v) &&
  Object.keys(v).sort().join() === 'max,min' &&
  isScore(v['min']) &&
  isScore(v['max']) &&
  v['min'] <= v['max'];

const testStoryFields = (themes: Set<string>): Fields => ({
  id: rule(
    (v) => typeof v === 'string' && TEST_STORY_ID.test(v),
    'is ts and 3 to 6 digits',
  ),
  title: rule(
    (v) => isText(v) && length(v) <= MAX.title,
    `is text of 1 to ${MAX.title} characters`,
  ),
  body: optional(
    rule(
      (v) => isText(v) && length(v) <= MAX.body,
      `is text of 1 to ${MAX.body} characters`,
    ),
  ),
  primaryFormat: rule(
    (v) => ['written', 'video', 'audio'].includes(v as string),
    'is written, video or audio',
  ),
  themes: rule(
    (v) =>
      Array.isArray(v) &&
      v.every((key) => themes.has(key)) &&
      new Set(v).size === v.length,
    'is a list of theme keys from dataset/themes.ts, each once',
  ),
  transcript: optional(
    rule(
      isTranscript,
      `is a list of 1 to ${MAX.paragraphs} paragraphs, each only startMs (a whole number, rising) and text (one line of 1 to ${MAX.paragraph} characters), ${MAX.transcript} characters in all`,
    ),
  ),
  expected: rule(
    isRange,
    'is only min and max, whole numbers from 0 to 100, min not above max',
  ),
  expectedNote: text,
  heldBack: rule((v) => typeof v === 'boolean', 'is true or false'),
});

/** The words a story of each format needs, and the ones it can't have. */
function wordsProblems(story: unknown): string[] {
  if (!isObject(story)) return [];
  const { primaryFormat, body, transcript } = story;
  if (primaryFormat === 'written')
    return [
      ...(body === undefined
        ? ['body is missing: a written story has one']
        : []),
      ...(transcript === undefined
        ? []
        : ['transcript is not for a written story']),
    ];
  return transcript === undefined
    ? ['transcript is missing: a video or audio story has one']
    : [];
}

/** Everything wrong with test-stories.json. How many stories it holds is not checked. */
export function testStoriesProblems(
  value: unknown,
  themes: Set<string>,
): string[] {
  const top = fieldProblems(value, {
    stories: rule(Array.isArray, 'is a list'),
  });
  if (top.length > 0) return top;
  const fields = testStoryFields(themes);
  const seen = new Set<unknown>();
  return (value as { stories: unknown[] }).stories.flatMap((story, i) => {
    const id = isObject(story) ? story['id'] : undefined;
    const problems = [...fieldProblems(story, fields), ...wordsProblems(story)];
    if (id !== undefined && seen.has(id))
      problems.push("id is another story's too");
    seen.add(id);
    const name =
      typeof id === 'string' && TEST_STORY_ID.test(id) ? id : `story ${i + 1}`;
    return problems.map((p) => `${name}: ${p}`);
  });
}

const AREA: Fields = { key: text, title: text, guidance: text };

/** Everything wrong with ai-config.json. */
export function aiConfigProblems(value: unknown): string[] {
  const problems = fieldProblems(value, {
    systemPrompt: text,
    areas: rule((v) => Array.isArray(v) && v.length > 0, 'is a list of areas'),
    model: text,
    principles: rule(
      (v) => Number.isInteger(v) && (v as number) >= 0,
      'is a version of the Sharing Principles, a whole number from 0',
    ),
  });
  const areas = isObject(value) ? value['areas'] : undefined;
  if (!Array.isArray(areas)) return problems;
  const keys = areas.map((a) => (isObject(a) ? a['key'] : undefined));
  return [
    ...problems,
    ...areas.flatMap((area, i) => [
      ...fieldProblems(area, AREA).map((p) => `area ${i + 1}: ${p}`),
      ...(keys.indexOf(keys[i]) < i
        ? [`area ${i + 1}: key is another area's too`]
        : []),
    ]),
  ];
}
