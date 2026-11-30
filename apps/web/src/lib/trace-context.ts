import { context, trace } from '@opentelemetry/api';

/**
 * The trace context web's server sends api-public-read (LG-16 A, Joel 30 Nov 2026): the W3C
 * `traceparent` of the page's own work, so api-public-read continues the page's trace and one
 * page visit is one timeline in Axiom. The single named exception to "web passes nothing from the
 * visitor to the public API" (D32, docs/api-conventions.md): only this header, never `tracestate`,
 * cookies, the address, the user agent or anything else of the visitor's.
 *
 * Built here from the active span's ids, never copied from a request header: the trace id is 32
 * hex digits and the parent our own span's 16, both checked, flag `01`. With tracing off (no
 * span: local runs, tests) it is a new trace, a UUID v7 like every Reference, so api-public-read's
 * event still has one.
 *
 * No Node built-ins: client components import the modules that call it (types, pure helpers),
 * though only the server ever sends.
 */
export function outgoingTraceparent(): string {
  const span = trace.getSpanContext(context.active());
  if (span && TRACE_ID.test(span.traceId) && SPAN_ID.test(span.spanId)) {
    return `00-${span.traceId}-${span.spanId}-01`;
  }
  return `00-${uuidv7Hex()}-${randomHex(8)}-01`;
}

const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/;
const SPAN_ID = /^(?!0{16})[0-9a-f]{16}$/;

function randomHex(bytes: number): string {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A new UUID v7 (RFC 9562) as 32 hex digits: 48 bits of Unix milliseconds, version 7, random. */
function uuidv7Hex(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let ms = Math.max(0, Math.floor(now));
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
