/**
 * The event's fields are a tree of plain objects (`{ http: { route } }`). These read and write it
 * by dotted path, and never let a key reach an object's prototype.
 */

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Never copied: they would reach an object's prototype instead of a field. */
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function merge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || UNSAFE_KEYS.has(key)) continue;
    const current = Object.hasOwn(target, key) ? target[key] : undefined;
    if (isObject(value) && isObject(current)) merge(current, value);
    else if (isObject(value)) {
      const copy: Record<string, unknown> = {};
      merge(copy, value);
      target[key] = copy;
    } else target[key] = value;
  }
}

/** `{ a: { b: value } }` for `a.b`. */
export function atPath(path: string, value: unknown): Record<string, unknown> {
  return path
    .split('.')
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<
    string,
    unknown
  >;
}

export function readPath(root: Record<string, unknown>, path: string): unknown {
  let at: unknown = root;
  for (const key of path.split('.')) {
    if (!isObject(at)) return undefined;
    at = at[key];
  }
  return at;
}
