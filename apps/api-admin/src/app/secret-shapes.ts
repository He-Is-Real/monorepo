import { isSecretField } from '@heisreal/logging/event';
import { REMOVED, type Work } from '@heisreal/secrets';
import { chars, TextReader } from './text-reader';

// The secrets a text gives away by what stands around them, or by how they begin.

const SPACE = chars('\\s');
const LINE_END = chars('\\r\\n');
const BACKSLASH = chars('\\\\');
const SLASH = chars('/');
const COLON = chars(':');
const QUOTE = chars('"\'');
const OPEN = chars('{\\[');
const CLOSE = chars('}\\]');

const SCHEME = chars('A-Za-z0-9+.-');
const URL_END = chars('\\s"\'<>');
const AUTHORITY_END = chars('/?#@');
const QUESTION = chars('?');
const AT = chars('@');

/** A URL without its user info and its whole query (a signed link's signature is there). */
export function withoutUrlSecrets(text: string, work: Work): string {
  const r = new TextReader(text, work);
  for (let at = 0; ;) {
    const colon = r.until(at, COLON);
    if (colon === r.length) return r.result();
    at = colon + 1;
    if (colon === 0 || !r.is(colon - 1, SCHEME)) continue;
    const start = afterSlashes(r, at);
    if (start === undefined) continue;
    at = r.until(start, URL_END);
    const host = afterUserInfo(r, start, at);
    if (host > start) r.replace(start, host, `${REMOVED}@`);
    const query = r.until(host, QUESTION, at);
    if (query + 1 < at) r.remove(query + 1, at);
  }
}

/** Where a URL goes on after its `//`, each slash JSON-escaped or not. */
function afterSlashes(r: TextReader, at: number): number | undefined {
  for (let slash = 0; slash < 2; slash++) {
    at = r.skip(at, BACKSLASH);
    if (!r.is(at, SLASH)) return undefined;
    at++;
  }
  return at;
}

/**
 * Where the host starts. A password written unencoded may hold `/`, `?` or `#`: with `user:`
 * before it, all goes up to the last `@`.
 */
function afterUserInfo(r: TextReader, start: number, end: number): number {
  const first = r.until(start, AUTHORITY_END, end);
  if (r.until(start, COLON, first) < first) {
    for (let at = end - 1; at >= first; at--) if (r.is(at, AT)) return at + 1;
    return start;
  }
  return first < end && r.is(first, AT) ? first + 1 : start;
}

const TOKEN = chars('\\w.~+/=-');
const DOTTED = chars('\\w.-');
const SCHEME_WORD = /(?:^|[^A-Za-z0-9_])(?:bearer|basic)$/i;
const CLERK_KEY = /(?<![A-Za-z0-9])(?:sk|rk|whsec)_[\w-]/;

/** Text without JWTs, `Bearer` and `Basic` credentials, and Clerk's keys. */
export function withoutTokens(text: string, work: Work): string {
  const r = new TextReader(text, work);
  for (let at = 0; at < r.length;) {
    const end = r.skip(at, DOTTED);
    if (end === at) {
      at++;
      continue;
    }
    const word = r.slice(at, end);
    if (SCHEME_WORD.test(word)) {
      const start = r.skip(end, SPACE);
      const close = r.skip(start, TOKEN);
      // An ordinary word ("Basic authentication failed") stays.
      if (
        start > end &&
        close > start &&
        !/^(?:[a-z]{1,19}|[.-]+)[.]?$/.test(r.slice(start, close))
      ) {
        r.remove(start, close);
        at = close;
        continue;
      }
    }
    const secret = Math.min(startOfJwt(word), startOfKey(word));
    if (secret < word.length) {
      r.remove(at + secret, at + word.length - dotsAtEnd(word));
    }
    at = end;
  }
  return r.result();
}

/** Where a JWT starts (its first part is `{"…` in base64); `word`'s length when it holds none. */
function startOfJwt(word: string): number {
  const start = word.indexOf('eyJ');
  const dot = start < 0 ? -1 : word.indexOf('.', start + 4);
  const second = word[dot + 1];
  return dot > 0 && second && second !== '.' ? start : word.length;
}

/** The same for one of Clerk's keys. */
function startOfKey(word: string): number {
  const start = word.search(CLERK_KEY);
  return start < 0 ? word.length : start;
}

function dotsAtEnd(word: string): number {
  let dots = 0;
  while (word[word.length - 1 - dots] === '.') dots++;
  return dots;
}

const NAME = chars('A-Za-z0-9_.-');
const SEPARATOR = chars(':=');
const ARROW = chars('>');
const BARE_END = chars('\\s,;&)\\]}"\'');
/** Headers whose value has spaces and `;` in it: the rest of the line goes. */
const WHOLE_LINE = /^(?:(?:proxy-)?authorization|(?:set-)?cookie)$/i;

/** Text without the value of any name that holds a secret (`isSecretField`, as in the logs). */
export function withoutSecretPairs(text: string, work: Work): string {
  const r = new TextReader(text, work);
  for (let at = 0; at < r.length;) {
    const end = r.skip(at, NAME);
    if (end === at) {
      at++;
      continue;
    }
    const start = valueAfter(r, end);
    if (start === undefined) {
      at = end;
      continue;
    }
    const name = r.slice(at, end);
    // "PersonSessionRefusedError: The database…" names an error, not a value.
    if (!isSecretField(name) || /(?:Error|Exception)$/.test(name)) {
      at = end;
      continue;
    }
    at = Math.max(endOfValue(r, start, WHOLE_LINE.test(name)), end);
    if (at > start) r.remove(start, at);
  }
  return r.result();
}

/** Where the value starts after a name: `name=`, `name: `, `"name":`, the quotes escaped or not. */
function valueAfter(r: TextReader, at: number): number | undefined {
  at = r.skip(at, BACKSLASH);
  if (r.is(at, QUOTE)) at++;
  at = r.skip(at, SPACE);
  if (!r.is(at, SEPARATOR)) return undefined;
  const arrow = r.text[at] === '=' && r.is(at + 1, ARROW);
  return r.skip(at + (arrow ? 2 : 1), SPACE);
}

/** Where the value at `at` ends, closed or cut off. */
function endOfValue(r: TextReader, at: number, wholeLine: boolean): number {
  const quoted = endOfQuoted(r, at);
  if (quoted !== undefined) return quoted;
  if (wholeLine) return r.until(at, LINE_END);
  if (!r.is(at, OPEN)) return r.until(at, BARE_END);
  let depth = 0;
  while (at < r.length) {
    const inside = endOfQuoted(r, at);
    if (inside !== undefined) {
      at = inside;
      continue;
    }
    // Backslashes before no quote are passed together, so they are looked at once.
    at = r.skip(at, BACKSLASH);
    if (r.is(at, OPEN)) depth++;
    else if (r.is(at, CLOSE)) depth--;
    at++;
    if (depth === 0) return at;
  }
  return at;
}

/**
 * Where the quoted value at `at` ends; undefined when none starts there. Its closing quote has as
 * many backslashes as its opening one, past those of the escaped backslashes before it.
 */
function endOfQuoted(r: TextReader, at: number): number | undefined {
  const quote = r.skip(at, BACKSLASH);
  if (!r.is(quote, QUOTE)) return undefined;
  const escapes = quote - at;
  let slashes = 0;
  for (let i = quote + 1; i < r.length; i++) {
    if (r.is(i, BACKSLASH)) {
      slashes++;
      continue;
    }
    if (r.text[i] === r.text[quote] && slashes % (2 * escapes + 2) === escapes)
      return i + 1;
    slashes = 0;
  }
  return r.length;
}
