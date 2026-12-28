import type { Work } from './work';

/** Values to look for, as bytes that share their beginnings. */
export interface Trie {
  next: Map<number, Trie>;
  /** A value ends here: found as it is, or as the middle of a base64 run (which goes whole). */
  ends?: 'plain' | 'base64';
}

/** A stretch of the text, in bytes. */
export interface Span {
  start: number;
  end: number;
}

/** Base64 is looked for only from this many characters: fewer match ordinary words by chance. */
const MIN_BASE64 = 8;

export const newTrie = (): Trie => ({ next: new Map() });

/** Adds `value` as it is and as it reads in base64, whatever stands before it there. */
export function addPattern(trie: Trie, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  add(trie, bytes, 'plain');
  for (const before of [0, 1, 2]) {
    // The characters `value` alone decides when `before` bytes come ahead of it in their group.
    const from = Math.ceil((before * 8) / 6);
    const to = Math.floor(((before + bytes.length) * 8) / 6);
    if (to - from < MIN_BASE64) continue;
    const run = Buffer.concat([Buffer.alloc(before), bytes]);
    for (const alphabet of ['base64', 'base64url'] as const)
      add(trie, Buffer.from(run.toString(alphabet).slice(from, to)), 'base64');
  }
}

function add(trie: Trie, bytes: Uint8Array, ends: 'plain' | 'base64'): void {
  let node = trie;
  for (const byte of bytes) {
    let next = node.next.get(byte);
    if (!next) node.next.set(byte, (next = newTrie()));
    node = next;
  }
  // Base64 takes the whole run with it, so it wins over the same characters as a plain value.
  if (node.ends !== 'base64') node.ends = ends;
}

/** One way to read the text at a place: the bytes it stands for, and where the next one starts. */
interface Reading {
  bytes: readonly number[];
  to: number;
}

/**
 * Every place where a value of `tries` stands in `text`. It is read once from start to end,
 * following each way its characters can be meant (as they are, `%XX`, a JSON escape), so an
 * encoding may cover any part of a value. A second look at the decoded text finds a value encoded
 * twice, as JSON inside JSON is.
 */
export function findPatterns(
  text: Uint8Array,
  tries: readonly Trie[],
  work: Work,
): Span[] {
  const found = findIn(text, tries, work);
  const decoded = decode(text, work);
  if (!decoded) return found;
  const { bytes, from, to } = decoded;
  return found.concat(
    findIn(bytes, tries, work).map(({ start, end }) => ({
      start: from[start],
      end: to[end - 1],
    })),
  );
}

function findIn(text: Uint8Array, tries: readonly Trie[], work: Work): Span[] {
  const found: Span[] = [];
  const base64: Span[] = [];
  /** By place: the values begun and not yet ended there, each with the earliest start it has. */
  const begun: (Map<Trie, number> | undefined)[] = [];
  const follow = (from: Trie, start: number, { bytes, to }: Reading) => {
    let node: Trie | undefined = from;
    for (const byte of bytes) {
      work.spend(1);
      node = node.next.get(byte);
      if (!node) return;
    }
    if (node.ends) {
      (node.ends === 'plain' ? found : base64).push({ start, end: to });
    }
    const there = (begun[to] ??= new Map());
    there.set(node, Math.min(start, there.get(node) ?? start));
  };
  for (let at = 0; at < text.length; at++) {
    const here = begun[at];
    begun[at] = undefined;
    for (const reading of readings(text, at, work)) {
      for (const trie of tries) follow(trie, at, reading);
      if (here) for (const [node, start] of here) follow(node, start, reading);
    }
  }
  if (base64.length === 0) return found;
  const runs = base64Runs(text, work);
  for (const { start, end } of base64)
    found.push({
      start: runs.start[start],
      end: Math.max(end, runs.end[start]),
    });
  return found;
}

const SPACE = 0x20;
const PERCENT = 0x25;
const PLUS = 0x2b;
const BACKSLASH = 0x5c;
const EQUALS = 0x3d;
const LETTER_U = 0x75;
const JSON_ESCAPES = new Map(
  Object.entries({ b: 8, f: 12, n: 10, r: 13, t: 9 }).map(([letter, byte]) => [
    letter.charCodeAt(0),
    byte,
  ]),
);

/** The ways to read `text` at `at`: always the byte itself first, then what it escapes. */
function readings(text: Uint8Array, at: number, work: Work): Reading[] {
  work.spend(1);
  const byte = text[at];
  const raw = { bytes: [byte], to: at + 1 };
  // A form writes a space as `+`.
  if (byte === PLUS) return [raw, { bytes: [SPACE], to: at + 1 }];
  const escaped =
    byte === PERCENT || byte === BACKSLASH ? unescape(text, at) : undefined;
  return escaped ? [raw, escaped] : [raw];
}

/** What the `%XX` or JSON escape at `at` stands for, if it is one. */
function unescape(text: Uint8Array, at: number): Reading | undefined {
  if (text[at] === PERCENT) {
    const byte = hex(text, at + 1, 2);
    return byte === undefined ? undefined : { bytes: [byte], to: at + 3 };
  }
  const letter = text[at + 1];
  if (letter === undefined) return undefined;
  if (letter !== LETTER_U) {
    const control = JSON_ESCAPES.get(letter);
    if (control !== undefined) return { bytes: [control], to: at + 2 };
    return isAlphanumeric(letter) ? undefined : { bytes: [letter], to: at + 2 };
  }
  const unit = hex(text, at + 2, 4);
  if (unit === undefined) return undefined;
  const low =
    unit >= 0xd800 &&
    unit < 0xdc00 &&
    text[at + 6] === BACKSLASH &&
    text[at + 7] === LETTER_U
      ? hex(text, at + 8, 4)
      : undefined;
  const units = low === undefined ? [unit] : [unit, low];
  return {
    bytes: [...Buffer.from(String.fromCharCode(...units), 'utf8')],
    to: at + 6 * units.length,
  };
}

/** The number `digits` hexadecimal digits at `at` write, in either case. */
function hex(text: Uint8Array, at: number, digits: number): number | undefined {
  let value = 0;
  for (let i = at; i < at + digits; i++) {
    const digit = Number.parseInt(String.fromCharCode(text[i] ?? 0), 16);
    if (Number.isNaN(digit)) return undefined;
    value = value * 16 + digit;
  }
  return value;
}

/** `text` with its escapes read once, and where each byte came from; undefined with none in it. */
function decode(text: Uint8Array, work: Work) {
  const bytes: number[] = [];
  const from: number[] = [];
  const to: number[] = [];
  let escapes = false;
  for (let at = 0; at < text.length;) {
    work.spend(1);
    const escaped =
      text[at] === PERCENT || text[at] === BACKSLASH
        ? unescape(text, at)
        : undefined;
    escapes ||= escaped !== undefined;
    const reading = escaped ?? { bytes: [text[at]], to: at + 1 };
    for (const byte of reading.bytes) {
      bytes.push(byte);
      from.push(at);
      to.push(reading.to);
    }
    at = reading.to;
  }
  return escapes ? { bytes: Uint8Array.from(bytes), from, to } : undefined;
}

const isAlphanumeric = (byte: number) =>
  (byte >= 0x30 && byte <= 0x39) ||
  (byte >= 0x41 && byte <= 0x5a) ||
  (byte >= 0x61 && byte <= 0x7a);
const isBase64 = (byte: number) =>
  isAlphanumeric(byte) || '+/-_'.includes(String.fromCharCode(byte));

/** By place: where the base64 run it is in starts and ends, its padding included. */
function base64Runs(text: Uint8Array, work: Work) {
  const start = new Int32Array(text.length);
  const end = new Int32Array(text.length);
  const skip = (at: number, wanted: (byte: number) => boolean) => {
    for (;;) {
      const next =
        at < text.length &&
        readings(text, at, work).find(
          ({ bytes }) => bytes.length === 1 && wanted(bytes[0]),
        );
      if (!next) return at;
      at = next.to;
    }
  };
  for (let at = 0; at < text.length;) {
    const run = skip(at, isBase64);
    const to = run === at ? at + 1 : skip(run, (byte) => byte === EQUALS);
    work.spend(to - at);
    start.fill(at, at, to);
    end.fill(to, at, to);
    at = to;
  }
  return { start, end };
}
