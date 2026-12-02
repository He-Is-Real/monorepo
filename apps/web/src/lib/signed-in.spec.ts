/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { clientUatSuffix, signedIn, signedInFromClientUat } from './signed-in';

/** The dev site's key in .env.example; Clerk's own getCookieSuffix gives `dpz1bVf4` for it. */
const KEY = 'pk_test_c3VwZXJiLW1pbmstODk2Ny5jbGVyay5hY2NvdW50cy5kZXYk';
const SUFFIXED = '__client_uat_dpz1bVf4';
const SIGN_IN_TIME = '1764672000';

const page = (cookie?: string) =>
  new NextRequest('https://heisreal.example/stories', {
    headers: cookie ? { cookie } : {},
  });

describe('user.signed_in from Clerk’s __client_uat cookie (LGG-1)', () => {
  const saved = process.env['CLERK_PUBLISHABLE_KEY'];
  beforeEach(() => {
    process.env['CLERK_PUBLISHABLE_KEY'] = KEY;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env['CLERK_PUBLISHABLE_KEY'];
    else process.env['CLERK_PUBLISHABLE_KEY'] = saved;
  });

  it('works out Clerk’s suffix for the publishable key', () => {
    expect(clientUatSuffix(KEY)).toBe('dpz1bVf4');
    expect(clientUatSuffix(undefined)).toBeUndefined();
  });

  it('is signed out with no cookie', () => {
    expect(signedIn(page())).toBe(false);
    expect(signedIn(page('theme=dark'))).toBe(false);
  });

  it('is signed out when the cookie is 0', () => {
    expect(signedIn(page('__client_uat=0'))).toBe(false);
    expect(signedIn(page(`__client_uat=0; ${SUFFIXED}=0`))).toBe(false);
  });

  it('is signed in when the cookie holds a sign-in time', () => {
    expect(signedIn(page(`__client_uat=${SIGN_IN_TIME}`))).toBe(true);
  });

  it('is signed in from the suffixed copy alone', () => {
    expect(signedIn(page(`${SUFFIXED}=${SIGN_IN_TIME}`))).toBe(true);
  });

  it('is signed in when either copy holds a time and the other is 0', () => {
    expect(signedIn(page(`__client_uat=0; ${SUFFIXED}=${SIGN_IN_TIME}`))).toBe(
      true,
    );
    expect(signedIn(page(`__client_uat=${SIGN_IN_TIME}; ${SUFFIXED}=0`))).toBe(
      true,
    );
  });

  it('ignores a copy with another site’s suffix', () => {
    expect(signedIn(page(`__client_uat_abcdefgh=${SIGN_IN_TIME}`))).toBe(false);
  });

  it('reads only the unsuffixed name when the site has no Clerk key', () => {
    delete process.env['CLERK_PUBLISHABLE_KEY'];
    expect(signedIn(page(`${SUFFIXED}=${SIGN_IN_TIME}`))).toBe(false);
    expect(signedIn(page(`__client_uat=${SIGN_IN_TIME}`))).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['letters', 'yes'],
    ['a number with letters', '17646x'],
    ['negative', '-1764672000'],
    ['a decimal', '1764672000.5'],
    ['spaces', ' 1764672000 '],
    ['leading zeros', '00'],
    ['leading zero before a time', '01764672000'],
    ['17 digits', '17646720001234567'],
    ['dotted text', 'abc.def.ghi'],
  ])('counts junk as signed out: %s', (_name, value) => {
    expect(signedInFromClientUat([value])).toBe(false);
    expect(signedInFromClientUat([value, '0'])).toBe(false);
    // Junk in one copy does not hide a time in the other.
    expect(signedInFromClientUat([value, SIGN_IN_TIME])).toBe(true);
  });
});
