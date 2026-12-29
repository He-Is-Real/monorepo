import { safeReturnPath, stepReturnPath } from './return-path';

// The return address is a query parameter anyone can write, so it must never send people to
// another site (an open redirect) or back to sign-in.
describe('safeReturnPath', () => {
  it.each([
    ['/stories/a-story?theme=hope#top', '/stories/a-story?theme=hope#top'],
    ['/about', '/about'],
  ])('keeps a path on this site: %s', (raw, expected) => {
    expect(safeReturnPath(raw)).toBe(expected);
  });

  // Clerk is sent this path, and the Block list's query holds emails and IP addresses.
  it.each([
    '/admin/block-list',
    '/admin/block-list?q-emails=a%40example.com#top',
    '/admin/block-list/?ip=203.0.113.7',
    '/admin/%62lock-list?%71%2Dips=203',
    `/admin/block-list?q-emails=${'%F0%9F%99%82'.repeat(200)}`,
  ])('returns to the Block list without its query: %s', (raw) => {
    expect(safeReturnPath(raw)).toBe('/admin/block-list');
  });

  // A link made before the Block list's query was left out can still hold it.
  it.each([
    [
      '/consent/terms?redirect_url=%2Fadmin%2Fblock-list%3Fip%3D203.0.113.7',
      '/consent/terms?redirect_url=%2Fadmin%2Fblock-list',
    ],
    [
      '/consent/%74erms?a=1&redirect_url=/admin/block-list?ip=203.0.113.7#top',
      '/consent/%74erms?redirect_url=%2Fadmin%2Fblock-list',
    ],
    [
      `/consent/testimony?redirect_url=%2Fadmin%2Fblock-list%3Fq-emails%3D${'a'.repeat(2048)}`,
      '/consent/testimony?redirect_url=%2Fadmin%2Fblock-list',
    ],
    [
      '/consent/terms?redirect_url=%2Fstories%3Ftheme%3Dhope',
      '/consent/terms?redirect_url=%2Fstories%3Ftheme%3Dhope',
    ],
    ['/consent/terms?ip=203.0.113.7', '/consent/terms'],
    [
      '/consent/terms?redirect_url=%2Fconsent%2Ftestimony%3Fredirect_url%3D%252Fadmin%252Fblock-list%253Fip%253D203.0.113.7',
      '/consent/terms',
    ],
  ])(
    'returns to an agreement step with only its own safe return: %s',
    (raw, expected) => {
      expect(safeReturnPath(raw)).toBe(expected);
    },
  );

  it.each([
    `/stories?q=${'a'.repeat(2048)}`,
    undefined,
    '',
    'https://evil.example/',
    '//evil.example/x',
    '/.//evil.example',
    '/..//evil.example',
    '/a/..//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    '/x\u0000',
    '/sign-in',
    '/sign-in?redirect_url=/about',
  ])('sends anything else home: %s', (raw) => {
    expect(safeReturnPath(raw)).toBe('/');
  });
});

// An agreement step returns to the page the person started from, never to a step: asked again on
// a step (the account check and a refused request can both send them), it keeps that page.
describe('stepReturnPath', () => {
  it.each([
    ['/stories?theme=hope', '/stories?theme=hope'],
    [
      '/consent/terms?redirect_url=%2Fstories%3Ftheme%3Dhope',
      '/stories?theme=hope',
    ],
    ['/consent/testimony?redirect_url=%2Fshare', '/share'],
    ['/consent/terms', '/'],
    ['/consent/terms?redirect_url=%2Fconsent%2Fterms', '/'],
    ['/consent/terms?redirect_url=https%3A%2F%2Fevil.example', '/'],
  ])('%s returns to %s', (here, expected) => {
    expect(stepReturnPath(here)).toBe(expected);
  });
});
