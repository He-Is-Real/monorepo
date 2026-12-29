/** The sign-in page. */
export const SIGN_IN_PATH = '/sign-in';
const BLOCK_LIST_PATH = '/admin/block-list';

/** `pathname` without percent-encoding or a slash at its end. */
function plainPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname).replace(/\/$/, '');
  } catch {
    return pathname; // not an encoded path
  }
}

/** Whether `pathname` is the Block list page, however it is written. */
export const isBlockList = (pathname: string): boolean =>
  plainPath(pathname) === BLOCK_LIST_PATH;

/** Whether `pathname` is an agreement step, however it is written. */
const isConsentStep = (pathname: string): boolean =>
  /^\/consent(\/|$)/.test(plainPath(pathname));

/**
 * Where to send someone after signing in: the page they came from (`/sign-in?redirect_url=…`),
 * if it is a path on this site; otherwise home. Only a same-site path (starting with one `/`,
 * no scheme, host, backslash or control characters) is kept, so the parameter can't send people
 * to another site, and never the sign-in page itself. The Block list returns without its query,
 * which holds emails and IP addresses: Clerk is sent this path (block-list-search.ts keeps them).
 * An agreement step keeps only its own return address, made safe the same way.
 */
export function safeReturnPath(
  raw: string | string[] | null | undefined,
): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (
    !value ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    /[\\\u0000-\u001f\u007f]/.test(value)
  ) {
    return '/';
  }
  let url: URL;
  try {
    url = new URL(value, 'https://site.invalid');
  } catch {
    return '/';
  }
  // Checked after parsing too: dot segments normalise `/.//evil.example` to `//evil.example`,
  // which a browser reads as another site.
  if (url.origin !== 'https://site.invalid' || url.pathname.startsWith('//'))
    return '/';
  if (
    url.pathname === SIGN_IN_PATH ||
    url.pathname.startsWith(`${SIGN_IN_PATH}/`)
  )
    return '/';
  if (isBlockList(url.pathname)) return BLOCK_LIST_PATH;
  const path = isConsentStep(url.pathname)
    ? withReturnTo(
        url.pathname,
        consentReturnPath(url.searchParams.get('redirect_url')),
      )
    : `${url.pathname}${url.search}${url.hash}`;
  return path.length > 2048 ? '/' : path;
}

/** The address of `page` (sign-in or an agreement step), returning to `back` (a safe path). */
export const withReturnTo = (page: string, back: string): string =>
  back === '/' ? page : `${page}?redirect_url=${encodeURIComponent(back)}`;

/** The sign-in page's address, returning to `path` afterwards. */
export const signInHref = (path: string): string =>
  withReturnTo(SIGN_IN_PATH, safeReturnPath(path));

/**
 * Where to go after an agreement step (/consent/terms, /consent/testimony): the page the person
 * came from (`redirect_url`, a path on this site), but never a step itself, which would only send
 * them round again.
 */
export function consentReturnPath(
  raw: string | string[] | null | undefined,
): string {
  const path = safeReturnPath(raw);
  const { pathname } = new URL(path, 'https://site.invalid');
  return isConsentStep(pathname) ? '/' : path;
}

/**
 * Where an agreement step should return to, for someone who is `here` now: this page, or, if they
 * are already on a step, the page that step returns to. So a second step (or the same one, asked
 * twice) keeps the page the person started from, and never returns to a step.
 */
export function stepReturnPath(here: string): string {
  const path = safeReturnPath(here);
  const { pathname, searchParams } = new URL(path, 'https://site.invalid');
  if (!isConsentStep(pathname)) return path;
  return consentReturnPath(searchParams.get('redirect_url'));
}
