import type { Context } from '@opentelemetry/api';
import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from '@heisreal/logging/tracing';
import {
  outcomeForStatus,
  traceFromHeader,
  type WideEvent,
} from '@heisreal/logging/event';

/**
 * The website's request event gets the page's route pattern, status and whole time
 * (`http.route`, `http.status_code`, `http.duration_ms`, the writing-logs skill's request fields),
 * so the dashboards can count the website in failure share and p95 like the APIs.
 *
 * Next runs the proxy before the page and gives it no hook for the response's end. But it runs
 * `handleRequest` twice for each request, each pass inside an OpenTelemetry span of its own
 * (`BaseServer.handleRequest`): first the proxy pass, whose span is the parent of the proxy's
 * event span, then the render pass, whose span ends after the response is sent, carrying the
 * route pattern (`next.route`) and the status. So the proxy ends its event's span and holds the
 * event here ({@link holdUntilResponse}); {@link RequestEnds}, a span processor given to
 * `startTracing` (lib/tracing.ts), writes it when that trace's render pass ends.
 *
 * - Spans are recorded for this even where they aren't sent (locally, e2e): nothing more leaves
 *   the process.
 * - A held event whose render pass never ends is written anyway after {@link HOLD_MAX_MS}, with
 *   what the proxy knew, as before. Without the processor (a process where `register` didn't
 *   run) the proxy writes at once.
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
  /** The proxy pass's span: ending, it isn't the response's end. */
  proxyPassSpanId?: string;
  timer: ReturnType<typeof setTimeout>;
}

interface Store {
  active: boolean;
  held: Map<string, Held>;
}

const KEY = Symbol.for('heisreal.web.requestEnds');

function store(): Store {
  const g = globalThis as { [KEY]?: Store };
  return (g[KEY] ??= { active: false, held: new Map() });
}

/** The page's route pattern and status, from the render pass's span. */
interface ResponseEnd {
  route?: string;
  status?: number;
}

/** Writes a held event with what is known about its response. Never throws. */
function finish(traceId: string, end: ResponseEnd): void {
  const { held } = store();
  const entry = held.get(traceId);
  if (!entry) return;
  held.delete(traceId);
  clearTimeout(entry.timer);
  const { event, method } = entry;
  try {
    const ms = event.elapsedMs();
    event.set({
      http: { route: end.route, status_code: end.status, duration_ms: ms },
    });
    if (end.status !== undefined) {
      event.setOutcome(outcomeForStatus(end.status));
      event.message(
        `${method} ${end.route ?? '(no route)'} ${end.status} in ${ms} ms`,
      );
    }
  } catch {
    // Logging never throws into the server.
  }
  event.write();
}

/**
 * Holds the proxy's event until the page is sent (see above). Ends its span now: the span is the
 * proxy's part of the work. `traceparent`: what Next handed the proxy (its proxy pass's span).
 * False when nothing would write it: the caller writes it at once.
 */
export function holdUntilResponse(
  event: WideEvent,
  method: string,
  traceparent: string | undefined,
): boolean {
  const s = store();
  if (!s.active || s.held.size >= MAX_HELD || s.held.has(event.traceId)) {
    return false;
  }
  event.endSpan();
  const timer = setTimeout(() => finish(event.traceId, {}), HOLD_MAX_MS);
  timer.unref?.();
  s.held.set(event.traceId, {
    event,
    method,
    proxyPassSpanId: traceFromHeader(traceparent)?.parentSpanId,
    timer,
  });
  return true;
}

/** The request's event while it waits for its page (`onRequestError` adds the error to it). */
export function heldRequestEvent(traceId: string): WideEvent | undefined {
  return store().held.get(traceId)?.event;
}

/**
 * Writes each held request event when its render pass's span ends (see above). Given to
 * `startTracing` as a processor, so it sees Next's spans before anything is filtered or sent.
 * Never throws.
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
