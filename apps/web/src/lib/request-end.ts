import { context, trace, type Context } from '@opentelemetry/api';
import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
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
import { finishedRequestTraceparent } from './visitor-address';

/**
 * The website's request event gets the page's route pattern, the status sent and the whole time
 * (`http.route`, `http.status_code`, `http.duration_ms`, the writing-logs skill's request fields),
 * so the dashboards count the website in failure share and p95 like the APIs. A search's own event
 * gets the number of stories found (`search.result_count`).
 *
 * Next runs the proxy before the page and gives it no hook for the response's end, so the proxy
 * ends its event's span and holds the event, with its search event if any
 * ({@link holdUntilResponse}). Both are written once two things have arrived for that trace:
 *
 * 1. **The page's end.** Next runs `handleRequest` twice for each request, each pass inside an
 *    OpenTelemetry span (`BaseServer.handleRequest`): the proxy pass, whose span is the parent of
 *    the proxy's event span, then the render pass, whose span ends with the route pattern
 *    (`next.route`) and the page's own result, Next's status (`http.status_code`). That result
 *    gives the event's `outcome` (a missing story is `not_found`, a failed render `error`).
 *    {@link RequestEnds} reads it, as a span processor given to `startTracing` (lib/tracing.ts).
 * 2. **The response's end** (Node's `http.server.response.finish` diagnostics channel), with the
 *    status actually sent: `http.status_code`. They differ when Next streams: the status goes out
 *    with the first bytes, before a missing story or a failed render is known, so the visitor gets
 *    200 while the page's result is 404 or 500. The status sent is the one Node writes in
 *    `writeHead`, seen per response through `http.server.request.start`; left off if none was.
 *
 * - The stories page hands over the number of stories it shows ({@link recordResultCount}), kept
 *   with its saved copy, so a copy served from memory still says it. Still one search event per
 *   search: written here once, never also by the page.
 * - Spans are recorded for this even where they aren't sent (locally, e2e): nothing more leaves
 *   the process.
 * - A held event that doesn't get both is written anyway after {@link HOLD_MAX_MS}, with what is
 *   known. Without the processor (a process where `register` didn't run) the proxy writes at once.
 * - The proxy and `instrumentation.ts` are bundled separately into the same process, so what
 *   they share lives on `globalThis`, like the log sinks.
 */

/** How long an event waits for its page before it is written without it. */
export const HOLD_MAX_MS = 60_000;
/** Held at most at once; beyond it, the proxy writes at once (never unbounded memory). */
const MAX_HELD = 5_000;

const NEXT_REQUEST_SPAN = 'BaseServer.handleRequest';

interface Held {
  event: WideEvent;
  method: string;
  /** The proxy pass's span: ending, it isn't the page's end. */
  proxyPassSpanId?: string;
  /** The search this request made, written beside the event. */
  search?: SearchEventInput;
  /** The stories the page showed for that search. */
  resultCount?: number;
  /** The page's end: its route pattern and Next's status. */
  page?: { route?: string; status?: number };
  /** The response's end: the status sent, if one was. */
  sent?: { status?: number };
  timer: ReturnType<typeof setTimeout>;
}

interface Store {
  active: boolean;
  watching: boolean;
  held: Map<string, Held>;
}

const KEY = Symbol.for('heisreal.web.requestEnds');

function store(): Store {
  const g = globalThis as { [KEY]?: Store };
  return (g[KEY] ??= { active: false, watching: false, held: new Map() });
}

/** Writes a held event and its search event with what is known. Never throws. */
function finish(traceId: string): void {
  const { held } = store();
  const entry = held.get(traceId);
  if (!entry) return;
  held.delete(traceId);
  clearTimeout(entry.timer);
  const { event, method, page, sent, search, resultCount } = entry;
  const ms = event.elapsedMs();
  try {
    event.set({
      http: {
        route: page?.route,
        status_code: sent?.status,
        duration_ms: page || sent ? ms : undefined,
      },
    });
    const result = page?.status ?? sent?.status;
    if (result !== undefined) event.setOutcome(outcomeForStatus(result));
    if (page || sent) {
      event.message(
        `${method} ${page?.route ?? '(no route)'} ${sent?.status ?? '(no status)'} in ${ms} ms`,
      );
    }
  } catch {
    // Logging never throws into the server.
  }
  event.write();
  if (search) {
    try {
      writeSearchEvent({
        ...search,
        durationMs: ms,
        outcome: event.outcome ?? 'ok',
        search: { ...search.search, result_count: resultCount },
      });
    } catch {
      // never throws
    }
  }
}

/** One of the two ends arrived; writes the event once both have. */
function arrived(traceId: string, part: Pick<Held, 'page' | 'sent'>): void {
  const entry = store().held.get(traceId);
  if (!entry) return;
  Object.assign(entry, part);
  if (entry.page && entry.sent) finish(traceId);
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
  if (!s.active || s.held.size >= MAX_HELD || s.held.has(event.traceId)) {
    return false;
  }
  event.endSpan();
  const timer = setTimeout(() => finish(event.traceId), HOLD_MAX_MS);
  timer.unref?.();
  s.held.set(event.traceId, {
    event,
    method,
    proxyPassSpanId: traceFromHeader(traceparent)?.parentSpanId,
    search,
    timer,
  });
  return true;
}

/** The request's event while it waits for its page (`onRequestError` adds the error to it). */
export function heldRequestEvent(traceId: string): WideEvent | undefined {
  return store().held.get(traceId)?.event;
}

/**
 * The number of stories the stories page shows for this request (its first render, or the saved
 * copy's), for the search event the proxy holds for it. Ignored when the request made no search.
 * Never throws.
 */
export function recordResultCount(count: number | undefined): void {
  try {
    const traceId = trace.getSpanContext(context.active())?.traceId;
    const entry = traceId ? store().held.get(traceId) : undefined;
    if (entry?.search && count !== undefined) entry.resultCount = count;
  } catch {
    // never throws
  }
}

/**
 * Watches every response for the status it sends (see above), once per process. Node's own
 * diagnostics channels: the response is only observed, never changed. Never throws.
 */
export function watchSentStatus(): void {
  const s = store();
  if (s.watching) return;
  s.watching = true;
  const sent = new WeakMap<object, number>();
  try {
    subscribe('http.server.request.start', (message) => {
      try {
        const response = (message as { response?: ServerResponse }).response;
        if (!response) return;
        const writeHead = response.writeHead;
        response.writeHead = function (
          this: ServerResponse,
          ...args: Parameters<ServerResponse['writeHead']>
        ) {
          // Node writes the head once; its first status is what the visitor gets.
          if (!this.headersSent && typeof args[0] === 'number') {
            sent.set(this, args[0]);
          }
          return writeHead.apply(this, args);
        } as ServerResponse['writeHead'];
      } catch {
        // never throws
      }
    });
    subscribe('http.server.response.finish', (message) => {
      try {
        const { request, response } = message as {
          request?: IncomingMessage;
          response?: ServerResponse;
        };
        if (!request || !response) return;
        // Next puts its proxy pass's trace on the request (the trace of the held event).
        const traceId = traceFromHeader(
          finishedRequestTraceparent(request),
        )?.traceId;
        if (traceId) arrived(traceId, { sent: { status: sent.get(response) } });
      } catch {
        // never throws
      }
    });
  } catch {
    // never throws
  }
}

/**
 * Hands each held request event the page's end when its render pass's span ends (see above).
 * Given to `startTracing` as a processor, so it sees Next's spans before anything is filtered or
 * sent. Never throws.
 */
export class RequestEnds implements SpanProcessor {
  constructor() {
    store().active = true;
  }

  onStart(_span: Span, _parentContext: Context): void {
    // Only ends matter.
  }

  onEnd(span: ReadableSpan): void {
    try {
      const { attributes } = span;
      if (attributes['next.span_type'] !== NEXT_REQUEST_SPAN) return;
      const { traceId, spanId } = span.spanContext();
      const entry = store().held.get(traceId);
      if (!entry || entry.proxyPassSpanId === spanId) return;
      const route = attributes['next.route'] ?? attributes['http.route'];
      const status = attributes['http.status_code'];
      arrived(traceId, {
        page: {
          route: typeof route === 'string' ? route : undefined,
          status: typeof status === 'number' ? status : undefined,
        },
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
