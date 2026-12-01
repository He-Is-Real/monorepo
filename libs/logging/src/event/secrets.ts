import { isObject, UNSAFE_KEYS } from './field-tree';

/**
 * Field names left out of a logged body, at any depth (the "Never" class): every credential,
 * key, signature and session id, whatever its case or separators (`accessKey`, `api_key`,
 * `X-Session-Id`, `sid`).
 */
const SECRET_PART =
  /token|secret|passw|passphrase|passcode|authori[sz]ation|cookie|signature|session|credential|key|bearer|jwt|card|cvc|cvv/;
const SECRET_WHOLE = /^(pass|pwd|auth|sig|sid|otp|pin)$|sid$/;

/** Whether a field with this name holds a secret or a session id (never logged). */
export function isSecretField(name: string): boolean {
  const flat = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SECRET_PART.test(flat) || SECRET_WHOLE.test(flat);
}

/** A request body with every secret-looking field removed (the skill: "strip them from bodies"). */
export function withoutSecrets(value: unknown, depth = 0): unknown {
  if (depth > 20) return '[deep]';
  if (Array.isArray(value))
    return value.map((v) => withoutSecrets(v, depth + 1));
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!isSecretField(key) && !UNSAFE_KEYS.has(key))
      out[key] = withoutSecrets(v, depth + 1);
  }
  return out;
}
