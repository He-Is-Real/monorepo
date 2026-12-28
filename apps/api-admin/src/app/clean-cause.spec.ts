import { type SecretAccessor, SecretsService, Work } from '@heisreal/secrets';
import { readSecret } from '@heisreal/secrets/read';
import { CAUSE_MAX, cleanCause, READ_MAX, WORK_MAX } from './clean-cause';

const UUID = '0193f1c2-7a4b-7c3d-8e5f-0a1b2c3d4e5f';
/** A password with characters URLs encode, and one that base64 writes with `+` and `/`. */
const PASSWORD = 'p/w+d?ünï &1=x';
const KEY = '>>>???~~~key-material';
const TOKEN = 'the-callers-own.sign-in_pass';
/** One that JSON escapes, and that nothing would take for a secret. */
const QUOTED = 'say "amen"\\\tüb🙂er / twice';
/** One read as main.ts reads its first, before there is an app. */
const AT_START_UP = 'walk by faith';
const PEM = `-----BEGIN PRIVATE KEY-----
one-line-of-a-made-up-pem
-----END PRIVATE KEY-----
`;

const clean = (text: string) => cleanCause(text, `Bearer ${TOKEN}`);

describe('a cause as staff may read it', () => {
  beforeAll(async () => {
    const values: Record<string, string> = {
      password: PASSWORD,
      key: `${KEY}\n`,
      pem: PEM,
      quoted: QUOTED,
      startup: AT_START_UP,
    };
    const client = {
      accessSecretVersion: async ({ name }: { name: string }) => [
        { payload: { data: values[name.split('/')[3]] } },
      ],
    } as unknown as SecretAccessor;
    const secrets = new SecretsService(client, 'test');
    await readSecret('startup', { project: 'test', client });
    for (const id of ['password', 'key', 'pem', 'quoted'])
      await secrets.get(id);
  });

  const base64 = (s: string) => Buffer.from(s).toString('base64');
  const base64url = (s: string) => Buffer.from(s).toString('base64url');

  /** Every character as `%XX`, letters and digits too. */
  const percent = (s: string) =>
    [...Buffer.from(s)]
      .map((byte) => `%${byte.toString(16).padStart(2, '0')}`)
      .join('');
  /** Only the character at `index` as `%XX`. */
  const percentAt = (s: string, index: number) =>
    s.slice(0, index) + percent(s[index]) + s.slice(index + 1);
  const json = (s: string) => JSON.stringify(s).slice(1, -1);
  /** Every character as JSON's `\\uXXXX`. */
  const unicode = (s: string) =>
    s
      .split('')
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join('');

  it.each([
    ['as it is', PASSWORD],
    ['read at start-up', AT_START_UP],
    ['JSON-escaped', json(QUOTED)],
    ['JSON-escaped, its slashes too', json(QUOTED).split('/').join('\\/')],
    ['JSON-escaped as code units', unicode(QUOTED)],
    [
      'JSON-escaped as capital code units',
      unicode(QUOTED).replace(/[a-f]/g, (c) => c.toUpperCase()),
    ],
    ['JSON inside JSON', json(json(QUOTED))],
    ['percent-encoded throughout', percent(PASSWORD)],
    ['percent-encoded throughout in capitals', percent(PASSWORD).toUpperCase()],
    ['percent-encoded in one letter', percentAt(AT_START_UP, 8)],
    ['percent-encoded twice', encodeURIComponent(encodeURIComponent(PASSWORD))],
    ['base64 percent-encoded', encodeURIComponent(base64(KEY))],
    ['base64 JSON-escaped', base64(KEY).split('/').join('\\/')],
    ['read with a line end', KEY],
    ['URL-encoded', encodeURIComponent(PASSWORD)],
    ['URL-encoded in part', encodeURI(PASSWORD)],
    [
      'URL-encoded in small letters',
      encodeURIComponent(PASSWORD).toLowerCase(),
    ],
    ['form-encoded', new URLSearchParams({ a: PASSWORD }).toString().slice(2)],
    ['base64', base64(PASSWORD)],
    ['base64 with + and /', base64(KEY)],
    ['base64url', base64url(KEY)],
    ['base64 after one letter', base64(`a${KEY}`)],
    ['base64 after two letters', base64(`ab${KEY}z`)],
    ['base64url after a user name', base64url(`user:${KEY}`)],
    ['a line of a longer key', 'one-line-of-a-made-up-pem'],
    ['the caller’s own token', TOKEN],
    ['the caller’s own token in base64', base64(TOKEN)],
  ])('has no secret this service holds: %s (REQ-ERR-052)', (_, secret) => {
    expect(clean(`It said ${secret} here`)).toBe('It said [removed] here');
  });

  it('has no known secret whatever stands before it (REQ-ERR-052)', () => {
    for (const before of ['%', '\\', '%2', '\\u00', '%25', 'walk by '])
      expect(clean(`${before}${percentAt(AT_START_UP, 8)}.`)).toBe(
        `${before}[removed].`,
      );
  });

  it.each([1, 2, 3, 4, 5])(
    'has no known secret in base64 %i bytes into a longer value (REQ-ERR-052)',
    (before) => {
      const longer = `${'~'.repeat(before)}${AT_START_UP}~~`;
      expect(clean(`It said ${base64(longer)}, ${base64url(longer)}`)).toBe(
        'It said [removed], [removed]',
      );
    },
  );

  it.each([
    [
      'a JWT',
      'refused eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln today',
      'refused [removed] today',
    ],
    ['a Bearer credential', 'sent Bearer abc123.def', 'sent Bearer [removed]'],
    ['a Basic credential', 'sent basic dXNlcjpwYXNz=', 'sent basic [removed]'],
    ['a Clerk key', 'key sk_test_AbC123 refused', 'key [removed] refused'],
    [
      'a URL’s user info',
      'at wss://root:p@ss/w?rd@db.example:8000/rpc',
      'at wss://[removed]@db.example:8000/rpc',
    ],
    [
      'a signed link’s query',
      'GET https://zone.example/a.jpg?X-Amz-Date=1&X-Amz-Signature=ab failed',
      'GET https://zone.example/a.jpg?[removed] failed',
    ],
    [
      'name=value',
      'failed: api_key=abc, next',
      'failed: api_key=[removed], next',
    ],
    ['name: value', 'password: hunter2', 'password: [removed]'],
    [
      'JSON',
      '{"user":"ann","accessKey":"a \\"b\\" c","n":1}',
      '{"user":"ann","accessKey":[removed],"n":1}',
    ],
    [
      'JSON inside JSON',
      '"{\\"password\\":\\"my pass\\",\\"n\\":1}"',
      '"{\\"password\\":[removed],\\"n\\":1}"',
    ],
    ['a list', '{"tokens":["abc","def"]}', '{"tokens":[removed]}'],
    ['a value cut off', '{"secret":"abc def', '{"secret":[removed]'],
    [
      'a Cookie header',
      'Cookie: theme=dark; __session=abc\nnext',
      'Cookie: [removed]\nnext',
    ],
    [
      'an Authorization header',
      'authorization: Digest username="ann", response="ab"',
      'authorization: [removed]',
    ],
    ['a key', 'key: is Ab1_'.padEnd(40, 'x9'), 'key: [removed] [removed]'],
    [
      'hexadecimal',
      'refused 9f86d081884c7d659a2feaa0c55ad015 today',
      'refused [removed] today',
    ],
    [
      'base64 with slashes in it',
      'refused 9j/4AAQSkZJRg/ABAQ/Kq8+Zz01/aB3== today',
      'refused [removed] today',
    ],
    [
      'an opaque part of a path',
      '/app/reset/9f86d081884c7d659a2f/page.js',
      '/app/reset/[removed]/page.js',
    ],
    [
      'base64 with a slash, in a path',
      'GET /app/reset/P4GbiCIkBWjx9Qw1zR7t//T69+IM60HtI=/page',
      'GET /app/reset/[removed]/page',
    ],
    ['two UUIDs in one', `key-less ${UUID}-${UUID}`, 'key-less [removed]'],
    [
      'JSON with a list and an object in it',
      '{"secret":{"a":["}",{"b":1}],"c":"x"},"n":1}',
      '{"secret":[removed],"n":1}',
    ],
    [
      'JSON inside JSON with a quote in the value',
      String.raw`{\"password\":\"a \\\"b\\\" c\",\"n\":1}`,
      String.raw`{\"password\":[removed],\"n\":1}`,
    ],
  ])('has no secret we never held: %s (REQ-ERR-052)', (_, text, cleaned) => {
    expect(clean(text)).toBe(cleaned);
  });

  it.each([
    'Not a story’s picture',
    'no answer within 10000 ms',
    'Clerk PATCH answered 503',
    'Basic authentication failed',
    'PersonSessionRefusedError: The database refused the session',
    'DatabaseQueryError: Found NONE for field `title`, with record `story:01J`, but expected a string',
    'Error: GET https://api.clerk.com/v1/users answered 422: task_queue is full',
    `no video ${UUID}, nor https://zone-1.b-cdn.net/${UUID}/thumbnail.jpg`,
    'Record story:01JEXAMPZE0123456789ABCDEF is not storyFile:a1b2c3d4e5f6g7h8i9j0',
    'no picture stories/01JEXAMPZE0123456789ABCDEF/9f86d081884c7d659a2feaa0c55ad015.webp',
    'PATCH /v1/users/user_2abcDEF345ghiJKL678mnoPQR/metadata',
    "Cannot find module '/app/node_modules/.pnpm/@nestjs+core@12.3.2_a1b2c3d4/dist/main.js:12:5'",
    'ENOTFOUND api-admin-1234567890123-nw.a.run.app',
    'fn::submit_story_version_2 failed: ERR_HTTP2_STREAM_CANCEL in story_by_status_2',
  ])('leaves an ordinary message whole: %s (REQ-ERR-051)', (text) => {
    expect(clean(text)).toBe(text);
  });

  it('is cut to its longest length only once it is clean (REQ-ERR-052)', () => {
    const padding = 'x '.repeat(CAUSE_MAX / 2 - 3);
    const long = `${padding}${PASSWORD} `;
    const cause = clean(long.padEnd(READ_MAX, 'y ')) ?? '';
    expect([...cause]).toHaveLength(CAUSE_MAX);
    expect(cause).toMatch(/x \[rem\w*…$/);
  });

  it('is left out when nothing is left, or when it is too long to clean (REQ-ERR-052)', () => {
    expect(clean('  ')).toBeUndefined();
    expect(clean('y '.repeat(READ_MAX / 2))).toBeDefined();
    expect(clean('y '.repeat(READ_MAX / 2) + 'y')).toBeUndefined();
  });

  // Steps are counted, never timed, so this says the same on any machine.
  it.each([
    'a',
    'a1',
    '1',
    ' ',
    '\\',
    '"',
    '=',
    ':',
    '://',
    'a://',
    'a://b:',
    '@',
    '%',
    '%2',
    '%25',
    '\\u',
    '\\"',
    'eyJ',
    'eyJ.',
    'Bearer ',
    'sk_',
    '.',
    '-',
    '/',
    'a/',
    '::',
    'a-',
    'a_1',
    'token',
    'token=',
    'token:[',
    'token:"\\',
    '[',
    '[\\',
    '{"',
    'cookie:',
    '0193f1c2-',
    'üé',
    'walk by ',
    'walk by faith',
    '%77alk',
    'd2Fsay',
    PASSWORD,
  ])('takes work in proportion to its length: %j over and over', (part) => {
    const steps = (length: number, start: string) => {
      const work = new Work(Infinity);
      const text = start + part.repeat(length).slice(0, length - start.length);
      cleanCause(text, `Bearer ${TOKEN}`, work);
      return work.spent;
    };
    for (const start of ['', 'token: [', 'a://b:', 'eyJ']) {
      const half = steps(READ_MAX / 2, start);
      const whole = steps(READ_MAX, start);
      expect(whole).toBeLessThan(half * 2.2);
      expect(whole).toBeLessThan(READ_MAX * 250);
    }
  });

  it('is left out when a token that repeats itself makes it take too much work', () => {
    const work = new Work(WORK_MAX);
    const own = 'ab'.repeat(2_000);
    expect(
      cleanCause('ab'.repeat(READ_MAX / 2), `Bearer ${own}`, work),
    ).toBeUndefined();
    expect(work.spent).toBeLessThan(WORK_MAX * 1.1);
  });
});
