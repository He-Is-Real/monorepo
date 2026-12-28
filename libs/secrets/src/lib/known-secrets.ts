/**
 * The secret values this process has read, kept only so that they can be taken out of a text.
 * Nothing answers the values: `rememberSecret` is for this library alone (index.ts leaves it out).
 */
const known = new Set<string>();

/** What stands in a text where a secret was. */
export const REMOVED = '[removed]';

/** A line of a secret (a PEM key's) shorter than this is no use alone, and may be an ordinary word. */
const MIN_LINE = 16;
/** Base64 inside a longer run is looked for only from this many characters: fewer match by chance. */
const MIN_BASE64_CORE = 8;

/** Remembers a value just read from Secret Manager, for {@link removeSecrets}. */
export function rememberSecret(value: string): void {
  for (const text of [value, value.trim()]) if (text) known.add(text);
  const lines = value.split(/\r?\n/).map((line) => line.trim());
  if (lines.length > 1)
    for (const line of lines) if (line.length >= MIN_LINE) known.add(line);
}

/**
 * `text` without any secret this process has read through this library, nor any of `also` (a
 * request's own token): as it is, URL-encoded (whole or in part) and in base64 (alone or inside a
 * longer value, as `user:password` is in a `Basic` header). A rotated secret's old values go too.
 */
export function removeSecrets(
  text: string,
  also: readonly string[] = [],
): string {
  const values = [...new Set([...known, ...also.filter(Boolean)])]
    // The longest first, so a secret that holds another goes whole.
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of values) {
    out = out.replace(plainOrUrlEncoded(value), REMOVED);
    out = removeBase64(out, value);
  }
  return out;
}

/** Matches `value` with each character as it is or percent-encoded (and a space as `+`). */
function plainOrUrlEncoded(value: string): RegExp {
  const source = [...value]
    .map((char) => {
      if (/[A-Za-z0-9]/.test(char)) return char;
      const plain = char.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
      const encoded = [...Buffer.from(char, 'utf8')]
        .map(
          (byte) =>
            '%' +
            byte
              .toString(16)
              .padStart(2, '0')
              .replace(/[a-f]/g, (hex) => `[${hex}${hex.toUpperCase()}]`),
        )
        .join('');
      return `(?:${plain}|${encoded}${char === ' ' ? '|\\+' : ''})`;
    })
    .join('');
  return new RegExp(source, 'g');
}

const BASE64_CHAR = /[A-Za-z0-9+/_-]/;

/** Takes out every base64 run (either alphabet) that holds `value`, wherever it starts in the run. */
function removeBase64(text: string, value: string): string {
  const bytes = Buffer.from(value, 'utf8');
  let out = removeRuns(text, bytes.toString('base64').replace(/=+$/, ''));
  out = removeRuns(out, bytes.toString('base64url'));
  for (const before of [0, 1, 2]) {
    // The characters `value` alone decides when `before` bytes come ahead of it in their group.
    const run = Buffer.concat([Buffer.alloc(before), bytes]);
    const from = Math.ceil((before * 8) / 6);
    const to = Math.floor((run.length * 8) / 6);
    if (to - from < MIN_BASE64_CORE) continue;
    for (const alphabet of ['base64', 'base64url'] as const)
      out = removeRuns(out, run.toString(alphabet).slice(from, to));
  }
  return out;
}

/** Takes out `part` with the rest of the base64 run it is in, its padding included. */
function removeRuns(text: string, part: string): string {
  let out = '';
  let rest = text;
  for (let at = rest.indexOf(part); at >= 0; at = rest.indexOf(part)) {
    let start = at;
    let end = at + part.length;
    // A short value is taken out only where it is the whole run.
    while (start > 0 && BASE64_CHAR.test(rest[start - 1])) start--;
    while (end < rest.length && BASE64_CHAR.test(rest[end])) end++;
    const whole = start === at && end === at + part.length;
    while (rest[end] === '=') end++;
    const remove = whole || part.length >= MIN_BASE64_CORE;
    out += rest.slice(0, start) + (remove ? REMOVED : rest.slice(start, end));
    rest = rest.slice(end);
  }
  return out + rest;
}
