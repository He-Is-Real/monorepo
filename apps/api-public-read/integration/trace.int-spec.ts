import type { INestApplication } from '@nestjs/common';
import { TestDatabase } from '@heisreal/database/integration-testing';
import { LOG_SINKS } from '@heisreal/logging/event';
import {
  flushTracing,
  resetTracing,
  startTracing,
  type TracingOptions,
} from '@heisreal/logging/tracing';
import { startPublicRead } from './app';

/**
 * LG-16 A (Joel, 2026-11-30): web's server sends api-public-read the page's `traceparent`, and
 * only that, so one page visit is one timeline in Axiom. api-public-read continues a well-formed
 * one: its request event's `ref` and its server span carry the page's trace id. Anything else a
 * caller sends (a malformed trace, `tracestate`, cookies) is never trusted or logged.
 */
const WEB_TRACE = '019ad2c4b7e07a3c9f1e2d3c4b5a6978';
const WEB_SPAN = '1a2b3c4d5e6f7a8b';

type SentSpan = {
  name: string;
  traceId: string;
  parentSpanId?: string;
  traceState?: unknown;
};

describe('a website page and api-public-read are one timeline (LG-16)', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  const events: Record<string, unknown>[] = [];
  const sent: SentSpan[] = [];
  const before = [...LOG_SINKS];
  const exporter: NonNullable<TracingOptions['exporter']> = {
    export(spans, done) {
      for (const span of spans) {
        sent.push({
          name: span.name,
          traceId: span.spanContext().traceId,
          parentSpanId: span.parentSpanContext?.spanId,
          traceState: span.spanContext().traceState,
        });
      }
      done({ code: 0 });
    },
    shutdown: async () => undefined,
  };

  beforeAll(async () => {
    LOG_SINKS.splice(0, LOG_SINKS.length, {
      write: (_severity, entry) => {
        if (entry['event'] === 'request') events.push(entry);
      },
    });
    expect(
      startTracing({
        service: 'api-public-read',
        exporter,
        scheduledDelayMillis: 1,
      }),
    ).toBe(true);
    t = await TestDatabase.create();
    ({ app, url } = await startPublicRead(t, undefined, undefined, {
      wideEvents: true,
    }));
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
    await resetTracing();
    LOG_SINKS.splice(0, LOG_SINKS.length, ...before);
  });
  beforeEach(() => {
    events.length = 0;
    sent.length = 0;
  });

  /** One public read; its request event and server span once both are written. */
  async function read(headers: Record<string, string>) {
    const res = await fetch(`${url}/v1/themes`, { headers });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    await vi.waitFor(() => expect(events).toHaveLength(1));
    await flushTracing();
    const span = sent.find((s) => s.name === 'GET /v1/themes');
    expect(span).toBeDefined();
    return { event: events[0], span: span as SentSpan };
  }

  it('continues the page’s trace: the request event’s ref and its span carry web’s trace id (LG-16)', async () => {
    // Exactly what web's server sends (apps/web trace-context.ts and its four readers).
    const { event, span } = await read({
      accept: 'application/json',
      'x-website-key': '',
      traceparent: `00-${WEB_TRACE}-${WEB_SPAN}-01`,
    });
    expect(event['ref']).toBe('019ad2c4-b7e0-7a3c-9f1e-2d3c4b5a6978');
    expect(span).toEqual({
      name: 'GET /v1/themes',
      traceId: WEB_TRACE,
      parentSpanId: WEB_SPAN,
      traceState: undefined,
    });
  });

  it.each([
    ['not a traceparent', 'drop table theme; --'],
    ['an all-zero trace', `00-${'0'.repeat(32)}-${WEB_SPAN}-01`],
    ['version ff', `ff-${WEB_TRACE}-${WEB_SPAN}-01`],
    ['extra words after it', `00-${WEB_TRACE}-${WEB_SPAN}-01 user@example.org`],
  ])(
    'trusts nothing from a traceparent that is %s: a new trace, and the value never logged (LG-16)',
    async (_, traceparent) => {
      const { event, span } = await read({ traceparent });
      const ref = String(event['ref']);
      expect(ref.replace(/-/g, '')).not.toBe(WEB_TRACE);
      expect(ref).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(span.traceId).toBe(ref.replace(/-/g, ''));
      expect(span.parentSpanId).toBeUndefined();
      expect(JSON.stringify(event)).not.toContain(traceparent);
    },
  );

  it('logs and keeps nothing else a caller sends beside the trace: no tracestate, no cookie (LG-16)', async () => {
    const { event, span } = await read({
      traceparent: `00-${WEB_TRACE}-${WEB_SPAN}-01`,
      tracestate: 'visitor=user@example.org',
      cookie: '__session=secret-session-token',
    });
    expect(event['ref']).toBe('019ad2c4-b7e0-7a3c-9f1e-2d3c4b5a6978');
    expect(span.traceState).toBeUndefined();
    const logged = JSON.stringify(event);
    expect(logged).not.toContain('user@example.org');
    expect(logged).not.toContain('secret-session-token');
  });
});
