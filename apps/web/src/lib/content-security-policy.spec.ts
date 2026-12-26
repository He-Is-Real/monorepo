import { buildPolicy } from './content-security-policy';

it('a page may load pictures from our two picture hosts and from the storage host the review page shows them from (REQ-DIR-033)', () => {
  const policy = buildPolicy({
    clerkHost: undefined,
    apis: [],
    bunny: {
      player: 'https://player.example',
      pictures: ['https://stream.example', 'https://images.example'],
      storage: 'https://storage.example',
    },
    development: false,
  });
  expect(policy).toMatch(
    /; img-src [^;]* https:\/\/stream\.example https:\/\/images\.example https:\/\/storage\.example;/,
  );
});

describe('pagePolicy with a malformed Clerk key', () => {
  const saved = process.env['CLERK_PUBLISHABLE_KEY'];
  afterEach(() => {
    if (saved === undefined) delete process.env['CLERK_PUBLISHABLE_KEY'];
    else process.env['CLERK_PUBLISHABLE_KEY'] = saved;
    jest.restoreAllMocks();
  });

  it.each(['sk_test_abc123', 'pk_test_not*base64', 'pk_live_abc123'])(
    'is still built, without Clerk, and logs one error line, for %s (REQ-DIR-033)',
    (key) => {
      process.env['CLERK_PUBLISHABLE_KEY'] = key;
      const errors = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { pagePolicy } = require('./content-security-policy');
        let policy = '';
        expect(() => (policy = pagePolicy())).not.toThrow();
        expect(policy).toMatch(/^default-src 'self'; script-src 'self'/);
        expect(policy).not.toMatch(/clerk\.accounts|https:\/\/[^ ]*abc/);
        // Built once per copy: a second answer logs nothing more.
        pagePolicy();
      });
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0][0])).toContain(
        'CLERK_PUBLISHABLE_KEY is not a Clerk publishable key',
      );
    },
  );
});
