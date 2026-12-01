import {
  type Attributes,
  context,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace as otel,
  TraceFlags,
} from '@opentelemetry/api';
import { JOINED_BY_ID_ATTRIBUTE, type Trace } from './trace';
import type { EventKind } from './wide-event';

/**
 * The OpenTelemetry side of an event (`@heisreal/logging/tracing`): the work's own span and its
 * child spans. Every function here is a no-op when tracing is off, and none throws.
 */

/** Our spans' tracer: OpenTelemetry's no-op one until `startTracing` registers the provider. */
const tracer = () => otel.getTracer('@heisreal/logging');

/**
 * The work's span: continuing the caller's span (`traceparent`) if there is one, else under the
 * active span (the website: Next's own request span), else a new trace with a UUID v7 trace id.
 * Undefined when tracing is off. Never throws.
 */
export function openSpan(
  kind: EventKind,
  incoming: Trace | undefined,
): Span | undefined {
  try {
    const parent = incoming?.parentSpanId
      ? otel.setSpanContext(ROOT_CONTEXT, {
          traceId: incoming.traceId,
          spanId: incoming.parentSpanId,
          // Everything is recorded and sent, whatever the caller's flag said.
          traceFlags: TraceFlags.SAMPLED,
          isRemote: true,
        })
      : context.active();
    const span = tracer().startSpan(
      kind,
      {
        kind: kind === 'job' ? SpanKind.CONSUMER : SpanKind.SERVER,
        // Marks a placeholder parent for `cleanSpan` to drop; the mark itself never leaves.
        ...(incoming?.joinedById
          ? { attributes: { [JOINED_BY_ID_ATTRIBUTE]: true } }
          : {}),
      },
      parent,
    );
    if (span.isRecording()) return span;
    span.end();
  } catch {
    // Tracing never throws into business code.
  }
  return undefined;
}

/** A child span of the event's span (a database query, an outside call), if tracing is on. */
export function childSpan(
  parent: Span | undefined,
  name: string,
  attributes: Attributes,
): Span | undefined {
  if (!parent) return undefined;
  try {
    return tracer().startSpan(
      name,
      { kind: SpanKind.CLIENT, attributes },
      otel.setSpan(ROOT_CONTEXT, parent),
    );
  } catch {
    return undefined;
  }
}

/** Ends a child span; `err`: what it threw (its type only, never its message). */
export function endChild(
  span: Span | undefined,
  attributes: Attributes,
  err?: unknown,
) {
  if (!span) return;
  try {
    span.setAttributes(attributes);
    if (err !== undefined) {
      span.setAttribute(
        'error.type',
        err instanceof Error ? err.name : 'Error',
      );
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
    span.end();
  } catch {
    // never throws
  }
}
