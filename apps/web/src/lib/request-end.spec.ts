/**
 * @jest-environment node
 */
import { context, type Span, trace } from '@opentelemetry/api';
import {
  LOG_SINKS,
  type LogSink,
  startEvent,
  traceFromHeader,
} from '@heisreal/logging/event';
import { resetTracing, startTracing } from '@heisreal/logging/tracing';
import {
  HOLD_MAX_MS,
  holdUntilResponse,
  recordResultCount,
  RequestEnds,
} from './request-end';

type Entry = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// A page that outlives its 60-second hold is a case the e2e suite can't wait for: its count must
// not land on a later request that shares its trace.
describe('the story count of a search (LG-2g)', () => {
  const entries: Entry[] = [];
  const sink: LogSink = { write: (_s, entry) => void entries.push(entry) };
  const sinks = [...LOG_SINKS];
  const log = console.log;
  const TRACE = '0fedcba98765432100fedcba98765432';
  const REQUEST_SPAN = { 'next.span_type': 'BaseServer.handleRequest' };

  beforeEach(() => {
    jest.useFakeTimers();
    LOG_SINKS.splice(0, LOG_SINKS.length, sink);
    entries.length = 0;
    console.log = () => undefined;
    startTracing({ service: 'web', env: {}, processors: [new RequestEnds()] });
  });

  afterEach(async () => {
    jest.useRealTimers();
    console.log = log;
    LOG_SINKS.splice(0, LOG_SINKS.length, ...sinks);
    await resetTracing();
  });

  const tracer = () => trace.getTracer('next.js');

  /** A search request as Next and the proxy see it: its proxy pass span, its event held. */
  function search(q: string): Span {
    const incoming = trace.setSpanContext(context.active(), {
      traceId: TRACE,
      spanId: '0fedcba987654321',
      traceFlags: 1,
      isRemote: true,
    });
    const proxyPass = tracer().startSpan(
      'BaseServer.handleRequest',
      { attributes: REQUEST_SPAN },
      incoming,
    );
    const traceparent = `00-${TRACE}-${proxyPass.spanContext().spanId}-01`;
    const event = startEvent('request', 'web', traceFromHeader(traceparent));
    const held = holdUntilResponse(event, 'GET', traceparent, {
      service: 'web',
      route: '/stories',
      durationMs: 1,
      outcome: 'ok',
      search: { q },
      who: {},
    });
    expect(held).toBe(true);
    return proxyPass;
  }

  /** The page's render pass: a child of the proxy pass, as Next runs it. */
  const renderPass = (proxyPass: Span) =>
    tracer().startSpan(
      'BaseServer.handleRequest',
      { attributes: { ...REQUEST_SPAN, 'next.route': '/stories' } },
      trace.setSpan(context.active(), proxyPass),
    );

  /** What the page does once it knows its stories: inside its render pass. */
  const pageCounts = (render: Span, count: number) =>
    context.with(trace.setSpan(context.active(), render), () =>
      recordResultCount(count),
    );

  const searchEvent = (q: string) =>
    entries.find((e) => e['event'] === 'search' && e['search']?.['q'] === q);

  it('a page still running after its hold ran out never gives its count to a later request with the same trace (LG-2g)', () => {
    const slowRender = renderPass(search('walking'));
    // The slow page's event is written without its page, after the hold's limit.
    jest.advanceTimersByTime(HOLD_MAX_MS);
    expect(searchEvent('walking')?.['search']).not.toHaveProperty(
      'result_count',
    );

    // A later search in the same trace is held; the slow page then finds its stories.
    const laterRender = renderPass(search('nothing-matches-this'));
    pageCounts(slowRender, 1);
    // The later page counts nothing of its own (its stories failed) and ends.
    laterRender.end();
    expect(searchEvent('nothing-matches-this')).toMatchObject({
      outcome: 'ok',
    });
    expect(searchEvent('nothing-matches-this')?.['search']).not.toHaveProperty(
      'result_count',
    );
  });

  it('two requests in flight with one visitor-sent trace each get their own page’s route, result and time, and their own count (SB31; LG-2, LG-2g)', () => {
    const walking = search('walking');
    const other = search('nothing-matches-this');
    const walkingRender = renderPass(walking);
    const otherRender = tracer().startSpan(
      'BaseServer.handleRequest',
      {
        attributes: {
          ...REQUEST_SPAN,
          'next.route': '/_not-found',
          'http.status_code': 404,
        },
      },
      trace.setSpan(context.active(), other),
    );
    pageCounts(walkingRender, 1);
    // Neither is written before its own page ends.
    expect(entries.filter((e) => e['event'] === 'request')).toHaveLength(0);
    otherRender.end();
    walkingRender.end();
    const requests = entries.filter((e) => e['event'] === 'request');
    expect(requests).toHaveLength(2);
    expect(requests.map((e) => [e['http']?.['route'], e['outcome']])).toEqual([
      ['/_not-found', 'not_found'],
      ['/stories', 'ok'],
    ]);
    for (const e of requests) {
      expect(e['http']?.['duration_ms']).toEqual(expect.any(Number));
    }
    expect(searchEvent('walking')?.['search']).toMatchObject({
      result_count: 1,
    });
    expect(searchEvent('nothing-matches-this')?.['search']).not.toHaveProperty(
      'result_count',
    );
  });

  it('a page’s own count still reaches its search event (LG-2g)', () => {
    const render = renderPass(search('walking'));
    // Deeper in the page, as the stories page records it.
    const child = tracer().startSpan(
      'render route (app) /stories',
      {},
      trace.setSpan(context.active(), render),
    );
    pageCounts(child, 1);
    child.end();
    render.end();
    expect(searchEvent('walking')?.['search']).toMatchObject({
      result_count: 1,
    });
  });
});
