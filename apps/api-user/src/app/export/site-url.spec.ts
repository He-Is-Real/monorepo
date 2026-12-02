import { siteUrlFromEnv } from './export.controller';

/**
 * The site's origin the "Download my data" file links each public story's page with
 * (REQ-PRO-038), from `SITE_URL`: an exact http(s) origin, or none (no links); anything else
 * stops api-user's start-up rather than put broken links in a person's file.
 */
describe('the site’s address for story-page links in the export', () => {
  it.each([
    ['https://heisreal.today', 'https://heisreal.today'],
    ['  https://dev.heisreal.today\n', 'https://dev.heisreal.today'],
    ['http://localhost:3000', 'http://localhost:3000'],
  ])('takes %j as the origin %j (REQ-PRO-038)', (value, origin) => {
    expect(siteUrlFromEnv({ SITE_URL: value })).toBe(origin);
  });

  it.each([undefined, '', '   '])(
    'gives no links when SITE_URL is %j (REQ-PRO-038)',
    (value) => {
      expect(siteUrlFromEnv({ SITE_URL: value })).toBeNull();
    },
  );

  it.each([
    'https://heisreal.today/',
    'https://heisreal.today/stories',
    'https://heisreal.today?x=1',
    'https://HEISREAL.today',
    'https://heisreal.today:443',
    'ftp://heisreal.today',
    'javascript:alert(1)',
    'heisreal.today',
  ])(
    'stops the start-up for %j, which isn’t an exact http(s) origin',
    (value) => {
      expect(() => siteUrlFromEnv({ SITE_URL: value })).toThrow(
        'SITE_URL is not an http(s) origin',
      );
    },
  );
});
