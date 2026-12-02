/**
 * Turning what the browser says about a page policy refusal into one line a person can act on:
 * which directive refused which address, and where. Pure, so it is unit tested
 * (violations.spec.ts); the browser wiring is in watch.ts.
 */

/** What a page's or frame's `securitypolicyviolation` event carries (the in-page script sends it). */
export interface Violation {
  /** The page or frame whose policy refused. */
  document: string;
  /** `effectiveDirective`: the directive that applied, e.g. `img-src`. */
  directive: string;
  /** `blockedURI`: the refused address, or `inline` / `eval` / `data` / `blob`. */
  blocked: string;
  /** `originalPolicy`: the whole policy, to quote the directive's sources. */
  policy: string;
  /** `report` for a report-only policy, `enforce` for an enforced one. */
  disposition: string;
  /** Where the refused load came from, when the browser says (`file:line`). */
  source: string;
}

/**
 * A console line that reports a refusal. Chromium: "Loading the image '…' violates the following
 * Content Security Policy directive: … The policy is report-only, …" (older versions: "[Report
 * Only] Refused to …"). Firefox: "Content-Security-Policy: The page’s settings observed the
 * loading of …".
 */
export const REFUSAL =
  /violates the following Content Security Policy|Refused to [\s\S]*Content Security Policy|Content-Security-Policy: The page’s settings (observed|blocked)/;

/** The directives a browser falls back to, in order, when the policy lacks `directive`. */
function fallbacks(directive: string): string[] {
  const base = directive.replace(/-(elem|attr)$/, '');
  const child = /^(worker|frame)-src$/.test(base) ? ['child-src'] : [];
  const script = base === 'worker-src' ? ['script-src'] : [];
  return [...new Set([directive, base, ...child, ...script, 'default-src'])];
}

/**
 * The text of the directive that refused, as the policy has it (`img-src 'self' blob:`), or the
 * directive's name alone when the policy has none of its fallbacks.
 */
export function quoted(v: Pick<Violation, 'directive' | 'policy'>): string {
  const own = new Map(
    v.policy
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => [d.split(/\s+/)[0], d]),
  );
  const name = fallbacks(v.directive).find((d) => own.has(d));
  return name ? (own.get(name) as string) : v.directive;
}

/**
 * One line per refusal from the event. It keeps Chromium's `directive: "…"` wording, so a test's
 * `expectedRefusals` pattern matches the event's line and the console's line alike.
 */
export function eventLine(v: Violation): string {
  const mode = v.disposition === 'report' ? 'report-only' : 'enforced';
  const from = v.source ? ` (from ${v.source})` : '';
  return `${v.document}: ${v.directive} refused ${v.blocked}${from}, directive: "${quoted(v)}" (${mode})`;
}

/**
 * Chromium's console text names the address and the directive: "Loading the script 'https://x'
 * violates the following Content Security Policy directive: "script-src 'self'". …". A line
 * this does not parse is kept whole, since it still says both.
 */
export function consoleLine(where: string, text: string): string {
  const m = text.match(
    /'([^']+)' violates the following Content Security Policy directive: "([\w-]+)/,
  );
  return m ? `${where}: ${m[2]} refused ${m[1]}; ${text}` : `${where}: ${text}`;
}

/**
 * The lines to report: every event line, and each console line no event already accounts for (a
 * refusal the page saw is in both; one the page cannot see, as a worker's or a frame the browser
 * would not show, is only in the console). Each line once.
 */
export function merge(events: Violation[], console: string[]): string[] {
  // The console quotes the directive that applied and the address; an inline or eval refusal
  // it names in words ("Executing inline script", "Evaluating a string"), which contain those.
  const told = (text: string) =>
    events.some(
      (v) =>
        text.includes(quoted(v).split(/\s+/)[0]) &&
        text.toLowerCase().includes(v.blocked.toLowerCase()),
    );
  return [
    ...new Set([
      ...events.map(eventLine),
      ...console.filter((line) => !told(line)),
    ]),
  ];
}
