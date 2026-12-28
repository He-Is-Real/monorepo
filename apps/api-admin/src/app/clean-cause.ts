import { keepReadSecrets, removeSecrets, Work } from '@heisreal/secrets';
import { withoutOpaqueRuns } from './opaque-runs';
import {
  withoutSecretPairs,
  withoutTokens,
  withoutUrlSecrets,
} from './secret-shapes';

// Loading this file is what makes a service keep the values it reads. main.ts loads it with the
// app module, before it reads its first secret at start-up.
keepReadSecrets();

/** The longest cause sent, in characters (api-admin.yaml, `StaffProblem.cause`). */
export const CAUSE_MAX = 1000;
/** The longest message cleaned, in UTF-16 units: a longer one is never cut to fit, so no secret is split. */
export const READ_MAX = 20_000;
/**
 * The most steps one cleaning takes: over twice what READ_MAX characters of ordinary words need. It
 * holds up every other request meanwhile: about 30 ms at this cap on a developer's PC.
 */
export const WORK_MAX = 500_000;

/**
 * A failure's cause as staff may read it: without passwords, keys or sign-in tokens, then cut to
 * {@link CAUSE_MAX} characters. `authorization` is the request's own header. The exact values this
 * process and this request hold go first; the passes after them catch a secret we never held.
 * Undefined when nothing is left, the message is too long or takes too much work, or cleaning
 * fails: no cause is sent rather than an unclean one.
 */
export function cleanCause(
  message: string,
  authorization?: string,
  work = new Work(WORK_MAX),
): string | undefined {
  if (message.length > READ_MAX) return undefined;
  try {
    const token = authorization?.replace(/^\s*\S+\s+/, '').trim();
    let text = removeSecrets(message, token ? [token] : [], work);
    for (const clean of [
      withoutUrlSecrets,
      withoutTokens,
      withoutSecretPairs,
      withoutOpaqueRuns,
    ]) {
      text = clean(text, work);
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
