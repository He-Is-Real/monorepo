import { isSecretField } from '@heisreal/logging/event';
import { REMOVED, removeSecrets } from '@heisreal/secrets';

/** The longest cause sent, in characters (api-admin.yaml, `StaffProblem.cause`). */
export const CAUSE_MAX = 1000;
/** As much of a message as is read: a longer one is cut first, so cleaning stays quick. */
const READ_MAX = 20_000;

/**
 * A failure's cause as staff may read it: without passwords, keys or sign-in tokens, then cut to
 * {@link CAUSE_MAX} characters. `authorization` is the request's own header. The exact values this
 * process and this request hold go first; the patterns after them catch a secret we never held.
 * Undefined when nothing is left or cleaning fails: no cause is sent rather than an unclean one.
 */
export function cleanCause(
  message: string,
  authorization?: string,
): string | undefined {
  try {
    const token = authorization?.replace(/^\s*\S+\s+/, '').trim();
    let text = removeSecrets(readable(message), token ? [token] : []);
    for (const clean of [
      withoutUrlSecrets,
      withoutTokens,
      withoutSecretPairs,
    ]) {
      text = clean(text);
    }
    const chars = [...text.trim()];
    if (chars.length === 0) return undefined;
    return chars.length > CAUSE_MAX
      ? `${chars.slice(0, CAUSE_MAX - 1).join('')}…`
      : chars.join('');
  } catch {
    return undefined;
  }
}

/** The part of `message` that is read, ending at a space so no secret is cut in two. */
function readable(message: string): string {
  if (message.length <= READ_MAX) return message;
  const cut = message.slice(0, READ_MAX);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 0));
}

/** A URL without its user info and its whole query (a signed link's signature is there). */
const withoutUrlSecrets = (text: string) =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>]+)/gi, (_, scheme, rest) => {
    // A password written unencoded may hold `/`, `?` or `#`: with `user:` before it, all goes up
    // to the last `@`.
    const bare = (rest as string).replace(
      /^(?:[^/?#@]*:[^\s]*@|[^/?#@]*@)/,
      `${REMOVED}@`,
    );
    return scheme + bare.replace(/\?.*$/, `?${REMOVED}`);
  });

/** Text without JWTs, `Bearer` and `Basic` credentials, and Clerk's keys. */
const withoutTokens = (text: string) =>
  text
    .replace(/eyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, REMOVED)
    .replace(
      /\b(Bearer|Basic)(\s+)([\w.~+/=-]+)/gi,
      (all, scheme, space, credential) =>
        // An ordinary word ("Basic authentication failed") stays.
        /^(?:[a-z]{1,19}|[.-]+)[.]?$/.test(credential)
          ? all
          : `${scheme}${space}${REMOVED}`,
    )
    .replace(/(?<![A-Za-z0-9])(?:sk|rk|whsec)_[\w-]+/g, REMOVED);

/** A name and what stands before its value: `name=`, `name: `, `"name":`, the quotes escaped or not. */
const NAME = /([A-Za-z0-9_.-]+)\\*["']?\s*(?:=>|[:=])\s*/g;
/** The value after it, closed or cut off. */
const VALUE = new RegExp(
  [
    String.raw`\\+"[^"]*"?`, // \"value\" (JSON inside JSON)
    String.raw`"(?:[^"\\]|\\.)*"?`,
    String.raw`'(?:[^'\\]|\\.)*'?`,
    String.raw`\[[^\]]*\]?`,
    String.raw`\{[^}]*\}?`,
    String.raw`[^\s,;&)\]}"']+`,
  ].join('|'),
  'y',
);
/** Headers whose value has spaces and `;` in it: the rest of the line goes. */
const WHOLE_LINE =
  /\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*[:=])(?!\s*["'\\])[^\r\n]+/gi;

/** Text without the value of any name that holds a secret (`isSecretField`, as in the logs). */
function withoutSecretPairs(text: string): string {
  const from = text.replace(WHOLE_LINE, `$1$2 ${REMOVED}`);
  let out = '';
  let kept = 0;
  for (const name of from.matchAll(NAME)) {
    const value = name.index + name[0].length;
    // "PersonSessionRefusedError: The database…" names an error, not a value.
    if (
      name.index < kept ||
      !isSecretField(name[1]) ||
      /(?:Error|Exception)$/.test(name[1])
    )
      continue;
    VALUE.lastIndex = value;
    const end = value + (VALUE.exec(from)?.[0].length ?? 0);
    out += from.slice(kept, value) + REMOVED;
    kept = end;
  }
  return out + from.slice(kept);
}
