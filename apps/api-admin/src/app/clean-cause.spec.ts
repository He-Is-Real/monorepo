import { type SecretAccessor, SecretsService } from '@heisreal/secrets';
import { CAUSE_MAX, cleanCause } from './clean-cause';

/** A password with characters URLs encode, and one that base64 writes with `+` and `/`. */
const PASSWORD = 'p/w+d?ünï &1=x';
const KEY = '>>>???~~~key-material';
const TOKEN = 'the-callers-own.sign-in_pass';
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
    };
    const client = {
      accessSecretVersion: async ({ name }: { name: string }) => [
        { payload: { data: values[name.split('/')[3]] } },
      ],
    } as unknown as SecretAccessor;
    const secrets = new SecretsService(client, 'test');
    for (const id of Object.keys(values)) await secrets.get(id);
  });

  const base64 = (s: string) => Buffer.from(s).toString('base64');
  const base64url = (s: string) => Buffer.from(s).toString('base64url');

  it.each([
    ['as it is', PASSWORD],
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
  ])('leaves an ordinary message whole: %s (REQ-ERR-051)', (text) => {
    expect(clean(text)).toBe(text);
  });

  it('is cut to its longest length only once it is clean (REQ-ERR-052)', () => {
    const padding = 'x '.repeat(CAUSE_MAX / 2 - 3);
    const cause = clean(`${padding}${PASSWORD} ${'y '.repeat(20_000)}`) ?? '';
    expect([...cause]).toHaveLength(CAUSE_MAX);
    expect(cause).toMatch(/x \[rem\w*…$/);
  });

  it('is left out when nothing is left', () => {
    expect(clean('  ')).toBeUndefined();
  });
});
