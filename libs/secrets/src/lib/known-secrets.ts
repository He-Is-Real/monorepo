import { addPattern, findPatterns, newTrie, type Trie } from './find-secrets';
import type { Work } from './work';

/** What stands in a text where a secret was. */
export const REMOVED = '[removed]';

/** A line of a secret (a PEM key's) shorter than this is no use alone, and may be an ordinary word. */
const MIN_LINE = 16;

/**
 * The secret values this process has read, kept only so that they can be taken out of a text, and
 * only in a service that asks for it ({@link keepReadSecrets}). Nothing answers the values:
 * `rememberSecret` is for this library alone (index.ts leaves it out).
 */
let known: { values: Set<string>; trie: Trie } | undefined;

/**
 * Keeps every secret value read from now on, for {@link removeSecrets}. A service calls this
 * before it reads its first secret; one that never does keeps nothing.
 */
export function keepReadSecrets(): void {
  known ??= { values: new Set(), trie: newTrie() };
}

/** Remembers a value just read from Secret Manager, if this service keeps them. */
export function rememberSecret(value: string): void {
  if (!known) return;
  const lines = value.split(/\r?\n/).map((line) => line.trim());
  const long =
    lines.length > 1 ? lines.filter((l) => l.length >= MIN_LINE) : [];
  for (const text of [value, value.trim(), ...long]) {
    if (!text || known.values.has(text)) continue;
    known.values.add(text);
    addPattern(known.trie, text);
  }
}

/**
 * `text` without any secret this process keeps, nor any of `also` (a request's own token): as it
 * is, JSON-escaped, percent-encoded in whole or in part, and in base64 alone or inside a longer
 * value (as `user:password` is in a `Basic` header). A rotated secret's old values go too.
 */
export function removeSecrets(
  text: string,
  also: readonly string[],
  work: Work,
): string {
  const asked = newTrie();
  for (const value of also) if (value) addPattern(asked, value);
  const bytes = Buffer.from(text, 'utf8');
  const found = findPatterns(
    bytes,
    known ? [known.trie, asked] : [asked],
    work,
  );
  if (found.length === 0) return text;
  let out = '';
  let kept = 0;
  let end = 0;
  for (const span of found.sort((a, b) => a.start - b.start)) {
    // Overlapping finds are one secret: a longer one that holds another goes whole.
    if (span.start >= end) {
      out += bytes.toString('utf8', kept, span.start) + REMOVED;
    }
    end = Math.max(end, span.end);
    kept = end;
  }
  return out + bytes.toString('utf8', kept);
}
