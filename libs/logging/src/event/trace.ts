import { randomBytes } from 'node:crypto';

/**
 * The request's reference (Joel 22–24 Nov 2026): a UUID v7, made by the browser
 * before it sends (or by the first service when no browser sent one), travelling as the W3C
 * `traceparent` trace id (the same 128 bits without dashes) and shown to people as their error
 * "Reference". OpenTelemetry (`@heisreal/logging/tracing`) makes new trace ids the same
 * way and continues an incoming one.
 */

/** A new UUID v7 (RFC 9562): 48 bits of Unix milliseconds, version 7, then random bits. */
export function uuidv7(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  let ms = BigInt(Math.max(0, Math.floor(now)));
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return dashed(bytes.toString('hex'));
}

/** 32 hex digits as 8-4-4-4-12. */
export function dashed(hex32: string): string {
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20)}`;
}

export interface Trace {
  /** The reference people see: the trace id with dashes. */
  ref: string;
  /** The W3C trace id: 32 lower-case hex digits. */
  traceId: string;
  /** The caller's span (a `traceparent`'s parent id): our span continues it. */
  parentSpanId?: string;
  /**
   * Joined by the trace id alone ({@link traceFromId}): `parentSpanId` is the placeholder
   * {@link JOINED_PARENT_SPAN_ID}, not a real span. Set only by `traceFromId`, never read from a
   * header, so a real caller whose span id equals the placeholder keeps its parent.
   */
  joinedById?: true;
}

const TRACEPARENT =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/**
 * The trace a `traceparent` header carries (W3C Trace Context), or undefined when it is missing
 * or not valid (version `ff`, an all-zero trace or parent id): then the service starts its own.
 */
export function traceFromHeader(
  header: string | string[] | undefined,
): Trace | undefined {
  const value = (Array.isArray(header) ? header[0] : header)
    ?.trim()
    .toLowerCase();
  const match = value ? TRACEPARENT.exec(value) : null;
  if (!match) return undefined;
  const [, version, traceId, parentId] = match;
  if (version === 'ff' || /^0+$/.test(traceId) || /^0+$/.test(parentId)) {
    return undefined;
  }
  return { ref: dashed(traceId), traceId, parentSpanId: parentId };
}

/**
 * The parent span id a trace joined by its id alone ({@link traceFromId}) is given, so the work's
 * span continues that trace. It names no real span: the work's span is marked with
 * {@link JOINED_BY_ID_ATTRIBUTE}, and `cleanSpan` (`@heisreal/logging/tracing`) removes the parent
 * of a marked span only, so it leaves as a root of the shared trace. A real `traceparent` may carry
 * the same id; its span is not marked and keeps its parent.
 */
export const JOINED_PARENT_SPAN_ID = '00000000000000ff';

/**
 * The private span attribute marking a span whose trace was joined by its id alone. Not in
 * `SPAN_ATTRIBUTES`, so it never leaves the process: `cleanSpan` reads it, then drops it.
 */
export const JOINED_BY_ID_ATTRIBUTE = 'heisreal.joined_by_id';

const TRACE_ID = /^[0-9a-f]{32}$/;

/**
 * The trace a bare W3C trace id carries (32 lower-case hex digits, not all zero), or undefined for
 * anything else: then the work starts its own trace. For a `media-jobs` message's `traceId`
 * (LG-11 A, Joel 30 Nov 2026): Dapr's Pub/Sub component drops message attributes, so the trace
 * travels in the message itself. No parent span travels with it ({@link JOINED_PARENT_SPAN_ID}).
 */
export function traceFromId(value: unknown): Trace | undefined {
  if (typeof value !== 'string' || !TRACE_ID.test(value)) return undefined;
  if (/^0+$/.test(value)) return undefined;
  return {
    ref: dashed(value),
    traceId: value,
    parentSpanId: JOINED_PARENT_SPAN_ID,
    joinedById: true,
  };
}

/** A new trace, for work no browser started. */
export function newTrace(now?: number): Trace {
  const ref = uuidv7(now);
  return { ref, traceId: ref.replace(/-/g, '') };
}

/**
 * Cloud Logging's trace field (`logging.googleapis.com/trace`), which groups our line with Cloud
 * Run's own request line: `projects/<project>/traces/<trace id>`. Undefined without a project
 * (a local run).
 */
export function cloudTrace(
  traceId: string,
  project: string | undefined = globalThis.process?.env?.['GCP_PROJECT'],
): string | undefined {
  return project ? `projects/${project}/traces/${traceId}` : undefined;
}

/** The field name Cloud Logging reads the trace from. */
export const TRACE_FIELD = 'logging.googleapis.com/trace';

/**
 * A W3C `traceparent` carrying `traceId`, for a call or message this work starts (the media
 * worker's calls to the result writer, a job put on Pub/Sub): its parent is `spanId` (the work's
 * span), or a new random id when spans are off. Always sampled (`01`).
 */
export function traceparentFor(traceId: string, spanId?: string): string {
  return `00-${traceId}-${spanId ?? randomBytes(8).toString('hex')}-01`;
}
