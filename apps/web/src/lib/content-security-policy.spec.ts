import { buildPolicy } from './content-security-policy';

describe('buildPolicy', () => {
  it('never carries a report address, whatever the environment gives it (REQ-DIR-034)', () => {
    const policy = buildPolicy({
      clerkHost: 'clerk.example.com',
      apis: ['https://api-user.example', 'https://api-admin.example'],
      bunny: {
        player: 'https://player.example',
        pictures: ['https://pictures.example'],
        storage: 'https://storage.example',
      },
      development: true,
    });
    expect(policy).toMatch(/^default-src 'self'; /);
    expect(policy).not.toMatch(/report-(uri|to)/);
  });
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
