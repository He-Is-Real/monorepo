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
 *   proxy): the render pass that ends it must be that span's child, and `onRequestError` must name
 *   the same span. The trace id alone isn't enough, because a visitor can send the same
 *   `traceparent` on several requests. Where a trace id is shared anyway, nothing is matched by
 *   it: a request arriving while another with its trace is held writes both at once, as the
 *   proxy knew them, and every request with that trace in the next {@link HOLD_MAX_MS} is written
 *   at once too. Neither is ever given the other's route, result, time or story count.
 * - **No status.** Next sends a page's status with its first bytes and then sets the result it
 *   finds later (a missing story is sent as 200 with the "not found" page), and every page here is
 *   streamed, so the status sent isn't known: `http.status_code` is left off. `outcome` is the
 *   page's result from Next's status (`not_found`, `error`).
 * - **Story count.** The stories page hands over the number of stories it shows
 *   ({@link recordResultCount}), kept with its saved copy, so a copy served from memory still
 *   says it. It is taken only from inside the held request's own page: the spans started under
 *   its proxy pass after it was held ({@link RequestEnds} `onStart`). A page that outlived its
 *   hold can still be running when a later request with the same trace is held: its count is
 *   dropped, never given to that request. Still one search event per search: written here once.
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
/** Held (and shared traces remembered) at most at once; never unbounded memory. */
const MAX_HELD = 5_000;
/** A held request's page spans remembered at most; past that, its count is dropped. */
const MAX_PAGE_SPANS = 1_000;

const NEXT_REQUEST_SPAN = 'BaseServer.handleRequest';

interface Held {
  event: WideEvent;
  method: string;
  /** The proxy pass's span: this request's identity. */
  proxyPassSpanId: string;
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
  /** By trace id: at most one request per trace is held. */
  held: Map<string, Held>;
  /** Trace ids two requests shared, oldest first, until when nothing is held for them. */
  shared: Map<string, number>;
}

const KEY = Symbol.for('heisreal.web.requestEnds');

function store(): Store {
  const g = globalThis as { [KEY]?: Store };
  return (g[KEY] ??= { active: false, held: new Map(), shared: new Map() });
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
function finish(traceId: string, page?: PageEnd): void {
  const { held } = store();
  const entry = held.get(traceId);
  if (!entry) return;
  held.delete(traceId);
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

/** Whether two requests have shared this trace lately (forgetting the expired ones). */
function isShared(s: Store, traceId: string, now: number): boolean {
  for (const [id, until] of s.shared) {
    if (until > now) break;
    s.shared.delete(id);
  }
  return s.shared.has(traceId);
}

/**
 * Holds the proxy's event (and its search event) until the page is sent (see above). Ends its
 * span now: the span is the proxy's part of the work. `traceparent`: what Next handed the proxy
 * (its proxy pass's span). False when nothing would write them, or their trace is shared (see
 * Identity): the caller writes them at once.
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
  const now = Date.now();
  if (isShared(s, event.traceId, now)) return false;
  if (s.held.has(event.traceId)) {
    // Two requests, one trace: neither is matched by it. The one held is written as it was.
    if (s.shared.size >= MAX_HELD) s.shared.clear();
    s.shared.set(event.traceId, now + HOLD_MAX_MS);
    finish(event.traceId);
    return false;
  }
  if (s.held.size >= MAX_HELD) return false;
  event.endSpan();
  const timer = setTimeout(() => finish(event.traceId), HOLD_MAX_MS);
  timer.unref?.();
  s.held.set(event.traceId, {
    event,
    method,
    proxyPassSpanId,
    pageSpans: new Set(),
    search,
    timer,
  });
  return true;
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
  const entry = store().held.get(trace.traceId);
  return entry?.proxyPassSpanId === trace.parentSpanId
    ? entry.event
    : undefined;
}

/**
 * The number of stories the stories page shows for this request (its first render, or the saved
 * copy's), for the search event the proxy holds for it. Ignored when the request made no search,
 * isn't held (its trace shared), or the page calling isn't the held request's own (see Story
 * count). Never throws.
 */
export function recordResultCount(count: number | undefined): void {
  try {
    const span = trace.getSpanContext(context.active());
    const entry = span ? store().held.get(span.traceId) : undefined;
    if (
      span &&
      entry?.search &&
      entry.pageSpans.has(span.spanId) &&
      count !== undefined
    ) {
      entry.resultCount = count;
    }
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
      const { traceId, spanId } = span.spanContext();
      const entry = store().held.get(traceId);
      if (!entry || entry.pageSpans.size >= MAX_PAGE_SPANS) return;
      if (parent === entry.proxyPassSpanId || entry.pageSpans.has(parent)) {
        entry.pageSpans.add(spanId);
      }
    } catch {
      // never throws
    }
  }

  onEnd(span: ReadableSpan): void {
    try {
      const { attributes } = span;
      if (attributes['next.span_type'] !== NEXT_REQUEST_SPAN) return;
      const { traceId } = span.spanContext();
      const entry = store().held.get(traceId);
      if (!entry) return;
      if (span.parentSpanContext?.spanId !== entry.proxyPassSpanId) return;
      const route = attributes['next.route'] ?? attributes['http.route'];
      const status = attributes['http.status_code'];
      finish(traceId, {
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
