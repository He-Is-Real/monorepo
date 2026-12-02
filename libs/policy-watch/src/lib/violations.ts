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

/** What a console line says refused, when it says it in a form this reads. */
export interface Parsed {
  /** The directive the console quotes, as the policy has it (`script-src`, not `script-src-elem`). */
  directive?: string;
  /** The refused address, or `inline` / `eval` for those refusals. */
  blocked?: string;
}

/**
 * Reads Chromium's console text: "Loading the script 'https://x' violates the following Content
 * Security Policy directive: "script-src 'self'". …", or "Executing inline script violates …"
 * (older: "Refused to load the script 'https://x' because it violates …").
 */
export function parse(text: string): Parsed {
  const directive = text.match(
    /violates the following Content Security Policy directive:? ["']([\w-]+)/,
  )?.[1];
  const address = text.match(/'([^']+)' (?:because it )?violates/)?.[1];
  const blocked =
    address ??
    (/inline (script|style|event handler)/i.test(text)
      ? 'inline'
      : /Evaluating a string|'unsafe-eval'/.test(text)
        ? 'eval'
        : undefined);
  return { directive, blocked };
}

/**
 * The console's line: the directive and the address first, when it says them, then the text
 * whole. A line this does not parse is kept whole, since it still says both.
 */
export function consoleLine(where: string, text: string): string {
  const { directive, blocked } = parse(text);
  return directive && blocked
    ? `${where}: ${directive} refused ${blocked}; ${text}`
    : `${where}: ${text}`;
}

/** A refusal the console reported. */
export interface ConsoleRefusal extends Parsed {
  /** The browser tab it came from (the watch's own name for it), so it is matched to that tab's events. */
  tab: string;
  /** From one of the tab's workers, which no page event can account for. */
  worker: boolean;
  /** The line to report (`consoleLine`). */
  line: string;
}

/** A page or frame's event, with the browser tab it came from. */
export interface PageRefusal extends Violation {
  tab: string;
}

/** `data:…` and `blob:…` as the event names them (`data`, `blob`); anything else as it is. */
const address = (a: string) => a.match(/^(data|blob):/)?.[1] ?? a;

/**
 * The same refusal: the page's console line for the page's own event, the same tab, directive
 * and address. A worker's line is never the page's: the worker's refusal is its own.
 */
function same(c: ConsoleRefusal, v: PageRefusal): boolean {
  return (
    !c.worker &&
    c.tab === v.tab &&
    c.directive !== undefined &&
    [v.directive, quoted(v).split(/\s+/)[0]].includes(c.directive) &&
    c.blocked !== undefined &&
    address(c.blocked) === address(v.blocked)
  );
}

/**
 * The lines to report: every event line, and each console line no event accounts for (a
 * refusal the page saw is in both; one the page cannot see, as a worker's or a frame the browser
 * would not show, is only in the console). Each line once.
 */
export function merge(
  events: PageRefusal[],
  console: ConsoleRefusal[],
): string[] {
  return [
    ...new Set([
      ...events.map(eventLine),
      ...console
        .filter((c) => !events.some((v) => same(c, v)))
        .map((c) => c.line),
    ]),
  ];
}
