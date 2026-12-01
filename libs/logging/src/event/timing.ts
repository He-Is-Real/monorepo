import { performance } from 'node:perf_hooks';
import { childSpan, endChild } from './span';
import { currentEvent } from './wide-event';

/**
 * Times one SurrealDB query or function into the current event's `db` group, and as a child
 * span `db <name>` when tracing is on. `name`: the query's name (libs/database `queryName`),
 * never its variables.
 */
export async function timeDb<T>(
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  const event = currentEvent();
  if (!event) return work();
  const span = childSpan(event.span, `db ${name}`, {
    'db.system.name': 'surrealdb',
    'db.operation.name': name,
  });
  const start = performance.now();
  let failure: unknown;
  try {
    return await work();
  } catch (err) {
    failure = err ?? 'error';
    throw err;
  } finally {
    event.recordDb(name, performance.now() - start);
    endChild(span, {}, failure);
  }
}

/**
 * Times one outside call (`clerk`, `bunny`, `stripe`, `resend`) into the current event's
 * `external.<name>`, with the answer's HTTP status (a `Response`'s), or `error` if it threw; and
 * as a child span `<name> <operation>` when tracing is on. `operation`: a fixed word (the HTTP
 * method), never an address or an id.
 */
export async function timeExternal<T>(
  name: string,
  work: () => Promise<T>,
  operation?: string,
): Promise<T> {
  const event = currentEvent();
  if (!event) return work();
  const span = childSpan(
    event.span,
    operation ? `${name} ${operation}` : name,
    {
      'external.service': name,
      ...(operation ? { 'external.operation': operation } : {}),
    },
  );
  const start = performance.now();
  let status: number | string | undefined;
  let failure: unknown;
  try {
    const result = await work();
    const s = (result as { status?: unknown } | null)?.status;
    if (typeof s === 'number') status = s;
    return result;
  } catch (err) {
    failure = err ?? 'error';
    status =
      err instanceof Error && /abort|timeout/i.test(err.name)
        ? 'timeout'
        : 'error';
    throw err;
  } finally {
    event.recordExternal(name, performance.now() - start, status);
    endChild(
      span,
      typeof status === 'number' ? { 'http.status_code': status } : {},
      failure,
    );
  }
}

/** A `fetch` that times every call as `external.<name>` (its span's operation: the method). */
export function timedFetch(
  name: string,
  fetcher: typeof fetch = fetch,
): typeof fetch {
  return (input, init) =>
    timeExternal(name, () => fetcher(input, init), methodOf(input, init));
}

const METHOD = /^[A-Z]{3,7}$/;

function methodOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): string {
  const method = (
    init?.method ??
    (typeof input === 'object' && 'method' in input ? input.method : 'GET')
  ).toUpperCase();
  return METHOD.test(method) ? method : 'OTHER';
}
