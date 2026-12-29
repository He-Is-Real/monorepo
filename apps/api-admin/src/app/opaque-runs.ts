import type { Work } from '@heisreal/secrets';
import { chars, TextReader } from './text-reader';

// The last pass: a long run of letters and digits that nothing explains may be a secret nobody
// named, so it goes. The names below are told from one by their shape; when unsure, it goes.

/** From this many characters a run is long. */
const LONG = 20;

const WORD_END = chars('\\s"\'`<>()\\[\\]{},;|');
const RUN = chars('A-Za-z0-9+/_=-');
const ESCAPE = chars('%\\\\');

const UUID =
  /(?<![\w+=-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w+=-])/gi;
const WHOLE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A story's picture at Bunny, in its folder (api-user's uploads.ts names it). */
const PICTURE = /^[0-9a-f]{32}\.webp$/;
const CLERK_USER = /^user_[A-Za-z0-9]{1,64}$/;
/** Until the year 3084 a ULID starts with 0. */
const ULID = /^0[0-9A-HJKMNP-TV-Z]{25}$/;
/** What SurrealDB makes for a record without an id of its own. */
const RANDOM_ID = /^[a-z0-9]{20}$/;
const TABLE = /(?:^|[^\w:])_?[a-z][A-Za-z]*:$/;

/** Endings a host name outside a URL has, so that `word.word` isn't taken for one. */
const HOST_ENDINGS = new Set(
  'app cloud co com dev eu example internal io local localhost net org run test today uk'.split(
    ' ',
  ),
);

/** Text without its long runs of `A-Z a-z 0-9 + / _ - =` that mix letters and digits. */
export function withoutOpaqueRuns(text: string, work: Work): string {
  const r = new TextReader(text, work);
  for (let at = 0; at < r.length;) {
    const end = r.until(at, WORD_END);
    if (end - at >= LONG) {
      const word = r.slice(at, end);
      const clean = cleanWord(word, work);
      if (clean !== word) r.replace(at, end, clean);
    }
    at = end + 1;
  }
  return r.result();
}

/** `word` with its host name kept whole, and the rest as {@link cleanNames} leaves it. */
function cleanWord(word: string, work: Work): string {
  // Each of these looks reads the word once.
  work.spend(word.length * 8);
  const scheme = word.indexOf('://');
  const start = scheme < 0 ? 0 : scheme + 3;
  const cut = word.slice(start).search(/[/:?#\\]/);
  const close = cut < 0 ? word.length : start + cut;
  const host = Math.max(word.lastIndexOf('@', close - 1) + 1, start);
  if (!isHost(word.slice(host, close), scheme >= 0))
    return cleanNames(word, work);
  return (
    withoutRuns(word.slice(0, host), work) +
    word.slice(host, close) +
    cleanNames(word.slice(close), work)
  );
}

function isHost(name: string, inUrl: boolean): boolean {
  const labels = name.replace(/\.$/, '').split('.');
  const ending = labels[labels.length - 1];
  return (
    labels.length > 1 &&
    labels.every((label) => /^[a-z0-9-]{1,63}$/.test(label)) &&
    (inUrl ? /^[a-z]{2,}$/.test(ending) : HOST_ENDINGS.has(ending))
  );
}

/** A file path or a code name (`fn::submit_story`) keeps every part that reads as words. */
function cleanNames(text: string, work: Work): string {
  work.spend(text.length * 8);
  const path = text.includes('/');
  const parts = text.split(path ? '/' : '::');
  const sure = parts.map(isSureName);
  // Base64 has slashes too, but hardly ever words between them.
  const named = path
    ? sure.filter(Boolean).length * 2 >= parts.filter(Boolean).length
    : parts.length > 1;
  if (!named) return isSnakeCase(text) ? text : withoutRuns(text, work);
  const between = path ? '/' : '::';
  const out: string[] = [];
  for (let i = 0; i < parts.length;) {
    // Parts side by side that aren't sure names may be one secret with a slash in it.
    let end = i + 1;
    if (!sure[i]) while (end < parts.length && !sure[end]) end++;
    const stretch = parts.slice(i, end);
    const joined = stretch.join(between);
    out.push(
      sure[i] || stretch.every(readsAsWords)
        ? joined
        : withoutRuns(joined, work),
    );
    i = end;
  }
  return out.join(between);
}

/** A part of a path that is surely a name: a word in small letters, a version, or an id of ours. */
const isSureName = (name: string) =>
  /^(?:[@.]?[a-z][a-z_.-]{2,}|v\d)$/.test(name) ||
  ULID.test(name) ||
  CLERK_USER.test(name) ||
  WHOLE_UUID.test(name) ||
  PICTURE.test(name);

/** A word in any of code's cases, a short number after it allowed: `story`, `HTTP2`, `staffMember`. */
const WORD = /^(?:[A-Z]+|[A-Z]?[a-z]+(?:[A-Z][a-z]+)*)\d{0,3}$/;
const isWord = (piece: string) => piece.length < LONG && WORD.test(piece);

/** Words and numbers joined by punctuation, with at most one short mix (a build's hash). */
function readsAsWords(name: string): boolean {
  const odd = name
    .split(/[-_.+@=~:]+/)
    .filter((piece) => piece && !isWord(piece) && !/^\d+$/.test(piece))
    .filter((piece) => !ULID.test(piece));
  return odd.length === 0 || (odd.length === 1 && odd[0].length <= 8);
}

/** A code name of one part: `ERR_HTTP2_STREAM_CANCEL`, `story_by_status_2`. */
const isSnakeCase = (text: string) =>
  /^(?:[a-z0-9_]+|[A-Z0-9_]+)[.:]?$/.test(text) &&
  text.includes('_') &&
  text
    .replace(/[.:]$/, '')
    .split('_')
    .every((piece) => !piece || isWord(piece) || /^\d{1,3}$/.test(piece));

/** `text` without its opaque runs, whatever it is part of. */
function withoutRuns(text: string, work: Work): string {
  const r = new TextReader(text, work);
  for (let at = 0; at < r.length;) {
    const end = endOfRun(r, at);
    if (end - at >= LONG) {
      const run = r.slice(at, end);
      if (isOpaque(run, work) && !isId(text, at, run, work)) r.remove(at, end);
    }
    at = Math.max(end, at + 1);
  }
  return r.result();
}

/** Where the run at `at` ends; its `+ / =` may be percent-encoded, its `/` JSON-escaped. */
function endOfRun(r: TextReader, at: number): number {
  for (;;) {
    at = r.skip(at, RUN);
    if (at >= r.length || !r.is(at, ESCAPE)) return at;
    const escape = /^(?:%2[bf]|%3d|\\\/)/i.exec(r.slice(at, at + 3));
    if (!escape) return at;
    at += escape[0].length;
  }
}

/** Whether what is left of `run` without its UUIDs is long and mixes letters and digits. */
function isOpaque(run: string, work: Work): boolean {
  work.spend(run.length * 40);
  return run
    .replace(/%2[bf]|%3d/gi, '/')
    .replace(UUID, ' ')
    .split(' ')
    .some((s) => s.length >= LONG && /[A-Za-z]/.test(s) && /\d/.test(s));
}

/** A Clerk user's id, or a record's after its table (`story:01J…`). */
function isId(text: string, at: number, run: string, work: Work): boolean {
  if (CLERK_USER.test(run)) return true;
  if (!ULID.test(run) && !RANDOM_ID.test(run)) return false;
  work.spend(65);
  return TABLE.test(text.slice(Math.max(0, at - 65), at));
}
