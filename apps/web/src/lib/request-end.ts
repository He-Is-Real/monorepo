import { context, trace, type Context } from '@opentelemetry/api';
import {
  outcomeForStatus,
  type SearchEventInput,
  traceFromHeader,
  type WideEvent,
  writeSearchEvent,
} from '@heisreal/logging/event';
import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from '@heisreal/logging/tracing';

/**
 * The website's request event gets the page's route pattern, its result and the whole time
 * (`http.route`, `outcome`, `http.duration_ms`, the writing-logs skill's request fields), so the
 * dashboards count the website in failure share and p95 like the APIs. A search's own event gets
 * the number of stories found (`search.result_count`).
 *
 * Next runs the proxy before the page and gives it no hook for the page's end. But it runs
 * `handleRequest` twice for each request, each pass inside an OpenTelemetry span of its own
 * (`BaseServer.handleRequest`): first the proxy pass, then the render pass, a child of the proxy
 * pass's span, which ends after the response is sent with the route pattern (`next.route`) and
 * Next's status for the page. So the proxy ends its event's span and holds the event, with its
 * search event if any ({@link holdUntilResponse}), and {@link RequestEnds}, a span processor
 * given to `startTracing` (lib/tracing.ts), writes them when that request's render pass ends.
 *
 * - **Identity.** A held request is its proxy pass's span (the `traceparent` Next hands the
 *   proxy), and it is held under that span's id: the render pass that ends it must be that
 *   span's child, and `onRequestError` must name the same span. Never by trace id alone: a
 *   visitor can send the same `traceparent` on several requests, and Next gives each its own
 *   proxy pass, so requests sharing a trace are each held and written with their own page's
 *   route, result, time and story count, never another's.
 * - **No status.** Next sends a page's status with its first bytes and then sets the result it
 *   finds later (a missing story is sent as 200 with the "not found" page), and every page here is
 *   streamed, so the status sent isn't known: `http.status_code` is left off. `outcome` is the
 *   page's result from Next's status (`not_found`, `error`).
 * - **Story count.** The stories page hands over the number of stories it shows
 *   ({@link recordResultCount}), kept with its saved copy, so a copy served from memory still
 *   says it. It is taken only from inside the held request's own page: the spans started under
 *   its proxy pass after it was held ({@link RequestEnds} `onStart`). A page that outlived its
 *   hold can still be running when a later request with the same trace is held: its spans
 *   belong to its own request, which is no longer held, so its count is dropped. Still one search event per search: written here once.
 * - Spans are recorded for this even where they aren't sent (locally, e2e): nothing more leaves
 *   the process.
 * - A held event whose page never ends is written after {@link HOLD_MAX_MS}, with what the
 *   proxy knew. Without the processor (a process where `register` didn't run) the proxy writes at
 *   once.
 * - The proxy and `instrumentation.ts` are bundled separately into the same process, so what
 *   they share lives on `globalThis`, like the log sinks.
 */

/** How long an event waits for its page before it is written without it. */
export const HOLD_MAX_MS = 60_000;
/** Held at most at once; never unbounded memory. */
const MAX_HELD = 5_000;
/** A held request's page spans remembered at most; past that, its count is dropped. */
const MAX_PAGE_SPANS = 1_000;

const NEXT_REQUEST_SPAN = 'BaseServer.handleRequest';

interface Held {
  event: WideEvent;
  method: string;
  /** The spans of this request's page: started under its proxy pass while it is held. */
  pageSpans: Set<string>;
  /** The search this request made, written beside the event. */
  search?: SearchEventInput;
  /** The stories the page showed for that search. */
  resultCount?: number;
  timer: ReturnType<typeof setTimeout>;
}

interface Store {
  active: boolean;
  /** By the proxy pass's span id: each request's own, even where a trace id is shared. */
  held: Map<string, Held>;
  /** A held request's page span id → its proxy pass's span id (the key in `held`). */
  pageOf: Map<string, string>;
}

const KEY = Symbol.for('heisreal.web.requestEnds');

function store(): Store {
  const g = globalThis as { [KEY]?: Store };
  return (g[KEY] ??= { active: false, held: new Map(), pageOf: new Map() });
}

/** The page's end, from its render pass's span. */
interface PageEnd {
  route?: string;
  status?: number;
}

/**
 * Writes a held event and its search event: with the page's end when given, else as the proxy
 * knew them (and no story count). Never throws.
 */
function finish(proxyPassSpanId: string, page?: PageEnd): void {
  const { held, pageOf } = store();
  const entry = held.get(proxyPassSpanId);
  if (!entry) return;
  held.delete(proxyPassSpanId);
  for (const spanId of entry.pageSpans) pageOf.delete(spanId);
  clearTimeout(entry.timer);
  const { event, method, search } = entry;
  const ms = event.elapsedMs();
  try {
    if (page) {
      event.set({ http: { route: page.route, duration_ms: ms } });
      if (page.status !== undefined) {
        event.setOutcome(outcomeForStatus(page.status));
      }
      event.message(
        `${method} ${page.route ?? '(no route)'} ${event.outcome ?? 'ok'} in ${ms} ms`,
      );
    }
  } catch {
    // Logging never throws into the server.
  }
  event.write();
  if (search) {
    try {
      writeSearchEvent(
        page
          ? {
              ...search,
              durationMs: ms,
              outcome: event.outcome ?? 'ok',
              search: { ...search.search, result_count: entry.resultCount },
            }
          : search,
      );
    } catch {
      // never throws
    }
  }
}

/**
 * Holds the proxy's event (and its search event) until the page is sent (see above). Ends its
 * span now: the span is the proxy's part of the work. `traceparent`: what Next handed the proxy
 * (its proxy pass's span). False when nothing would write them: the caller writes them at once.
 */
export function holdUntilResponse(
  event: WideEvent,
  method: string,
  traceparent: string | undefined,
  search?: SearchEventInput,
): boolean {
  const s = store();
  const proxyPassSpanId = traceFromHeader(traceparent)?.parentSpanId;
  if (!s.active || !proxyPassSpanId) return false;
  // Next makes a new proxy pass for every request, so this is never already held; if it were,
  // the request would be matched to nobody's page.
  if (s.held.has(proxyPassSpanId) || s.held.size >= MAX_HELD) return false;
  event.endSpan();
  const timer = setTimeout(() => finish(proxyPassSpanId), HOLD_MAX_MS);
  timer.unref?.();
  s.held.set(proxyPassSpanId, {
    event,
    method,
    pageSpans: new Set(),
    search,
    timer,
  });
  return true;
}

/**
 * How many requests with trace `traceId` are held now (e2e only: the shared-trace test's barrier,
 * app/e2e-held-requests/route.ts). Never throws.
 */
export function heldRequests(traceId: string): number {
  let n = 0;
  for (const { event } of store().held.values()) {
    if (event.traceId === traceId) n++;
  }
  return n;
}

/**
 * The request's event while it waits for its page, for `onRequestError`: only when `traceparent`
 * (the errored request's, as Next set it) names the same proxy pass, so an error is never put on
 * another request's event.
 */
export function heldRequestEvent(
  traceparent: string | undefined,
): WideEvent | undefined {
  const trace = traceFromHeader(traceparent);
  if (!trace?.parentSpanId) return undefined;
  const entry = store().held.get(trace.parentSpanId);
  return entry?.event.traceId === trace.traceId ? entry.event : undefined;
}

/**
 * The number of stories the stories page shows for this request (its first render, or the saved
 * copy's), for the search event the proxy holds for it. Ignored when the request made no search,
 * isn't held, or the page calling isn't a held request's own (see Story count). Never throws.
 */
export function recordResultCount(count: number | undefined): void {
  try {
    const span = trace.getSpanContext(context.active());
    const s = store();
    const request = span ? s.pageOf.get(span.spanId) : undefined;
    const entry = request ? s.held.get(request) : undefined;
    if (entry?.search && count !== undefined) entry.resultCount = count;
  } catch {
    // never throws
  }
}

/**
 * Remembers the spans of each held request's page (for {@link recordResultCount}), and writes
 * each held request event when its own render pass's span ends: a
 * `BaseServer.handleRequest` span whose parent is that request's proxy pass (see above). Given to
 * `startTracing` as a processor, so it sees Next's spans before anything is filtered or sent.
 * Never throws.
 */
export class RequestEnds implements SpanProcessor {
  constructor() {
    store().active = true;
  }

  /** Remembers the spans of a held request's page: under its proxy pass, started once held. */
  onStart(span: Span, _parentContext: Context): void {
    try {
      const parent = span.parentSpanContext?.spanId;
      if (!parent) return;
      const s = store();
      // Its parent is a held request's proxy pass, or a span of that request's page.
      const request = s.held.has(parent) ? parent : s.pageOf.get(parent);
      const entry = request ? s.held.get(request) : undefined;
      if (!request || !entry || entry.pageSpans.size >= MAX_PAGE_SPANS) return;
      const { spanId } = span.spanContext();
      entry.pageSpans.add(spanId);
      s.pageOf.set(spanId, request);
    } catch {
      // never throws
    }
  }

  onEnd(span: ReadableSpan): void {
    try {
      const { attributes } = span;
      if (attributes['next.span_type'] !== NEXT_REQUEST_SPAN) return;
      const parent = span.parentSpanContext?.spanId;
      const entry = parent ? store().held.get(parent) : undefined;
      if (!parent || !entry) return;
      if (span.spanContext().traceId !== entry.event.traceId) return;
      const route = attributes['next.route'] ?? attributes['http.route'];
      const status = attributes['http.status_code'];
      finish(parent, {
        route: typeof route === 'string' ? route : undefined,
        status: typeof status === 'number' ? status : undefined,
      });
    } catch {
      // never throws
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
