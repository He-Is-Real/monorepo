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
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import {
  countFailedLogWrite,
  failedLogWrites,
  type LogFields,
  logEntry,
  type LogSink,
  type ServiceFields,
  serviceFields,
  type Severity,
  writeEntry,
} from '../index';
import './instance';
import { logHash, searchHash } from './keys';
import {
  cloudTrace,
  dashed,
  JOINED_BY_ID_ATTRIBUTE,
  newTrace,
  type Trace,
  TRACE_FIELD,
  traceparentFor,
} from './trace';
import { clientKind } from './user-agent';

export { type ServiceFields, serviceFields };

/**
 * One wide event per request or job (the writing-logs skill, Joel 22 Nov 2026): started
 * at the edge, given fields while the work runs, written once when it ends, success or failure.
 * Field names and data classes: the skill's tables and the logging decision doc's log event shape.
 *
 * Each event is also an OpenTelemetry span (`@heisreal/logging/tracing`) when tracing
 * is on: started with the event, ended when it is written, with `timeDb` and `timeExternal` as
 * its child spans. Its trace id is the event's `ref`. Tracing off (locally, tests): no spans, and
 * everything else is the same.
 */

/** Our spans' tracer: OpenTelemetry's no-op one until `startTracing` registers the provider. */
const tracer = () => otel.getTracer('@heisreal/logging');

/**
 * The work's span: continuing the caller's span (`traceparent`) if there is one, else under the
 * active span (the website: Next's own request span), else a new trace with a UUID v7 trace id.
 * Undefined when tracing is off. Never throws.
 */
function openSpan(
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
function childSpan(
  event: WideEvent,
  name: string,
  attributes: Attributes,
): Span | undefined {
  const parent = event.span;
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
function endChild(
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

/** How the work ended, in words we can count. */
export type Outcome =
  | 'ok'
  | 'input_refused'
  | 'not_found'
  | 'rate_limited'
  | 'restarting'
  /** Any other refusal: not signed in, not allowed, a conflict or a precondition. */
  | 'refused'
  | 'error';

/** What an HTTP status means when nothing more specific was recorded. */
export function outcomeForStatus(status: number): Outcome {
  if (status < 400) return 'ok';
  if (status === 404) return 'not_found';
  if ([400, 413, 415, 422].includes(status)) return 'input_refused';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'error';
  return 'refused';
}

/** Outcomes whose long text is written in full. */
const PLAIN_LONG_TEXT: ReadonlySet<Outcome> = new Set([
  'error',
  'input_refused',
  'rate_limited',
]);

export type EventKind = 'request' | 'job';

/** `error.*` on the event: our own words, never what someone sent. */
export interface ErrorFields {
  type: string;
  code?: string;
  retriable?: boolean;
  /** Written by us; never quotes a request or a database error. */
  message?: string;
}

interface Timing {
  calls: number;
  total_ms: number;
  slowest?: { name: string; ms: number };
}

interface ExternalTiming {
  calls: number;
  ms: number;
  status?: number | string;
}

/**
 * Where an event goes: stdout (Cloud Run hands it to Cloud Logging, London), which also hands it
 * to every sink added with `addLogSink` (Axiom; `@heisreal/logging/axiom`). Tests replace
 * the list to capture events.
 */
export type { LogSink };

const stdoutSink: LogSink = { write: writeEntry };

/** Every sink an event is written to. */
export const LOG_SINKS: LogSink[] = [stdoutSink];

export { failedLogWrites };

function emit(severity: Severity, entry: Record<string, unknown>): void {
  for (const sink of LOG_SINKS) {
    try {
      sink.write(severity, entry);
    } catch {
      countFailedLogWrite();
    }
  }
}

/**
 * Google refuses a log entry over 256 KB. A line longer than this has its plain long text cut
 * (longest first) until it fits, and says which fields were cut (`debug.truncated_fields`);
 * their `_length` keeps the full length.
 */
export const MAX_ENTRY_BYTES = 200_000;

/**
 * Whether this process has written a request or job event yet (Joel 24 Nov 2026): the
 * first one it writes is its cold start (`process.cold_start: true`), every later one `false`.
 */
let eventWritten = false;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Never copied: they would reach an object's prototype instead of a field. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function merge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || UNSAFE_KEYS.has(key)) continue;
    const current = Object.hasOwn(target, key) ? target[key] : undefined;
    if (isObject(value) && isObject(current)) merge(current, value);
    else if (isObject(value)) {
      const copy: Record<string, unknown> = {};
      merge(copy, value);
      target[key] = copy;
    } else target[key] = value;
  }
}

/** `{ a: { b: value } }` for `a.b`. */
function atPath(path: string, value: unknown): Record<string, unknown> {
  return path
    .split('.')
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<
    string,
    unknown
  >;
}

function readPath(root: Record<string, unknown>, path: string): unknown {
  let at: unknown = root;
  for (const key of path.split('.')) {
    if (!isObject(at)) return undefined;
    at = at[key];
  }
  return at;
}

/**
 * Field names left out of a logged body, at any depth (the "Never" class): every credential,
 * key, signature and session id, whatever its case or separators (`accessKey`, `api_key`,
 * `X-Session-Id`, `sid`).
 */
const SECRET_PART =
  /token|secret|passw|passphrase|passcode|authori[sz]ation|cookie|signature|session|credential|key|bearer|jwt|card|cvc|cvv/;
const SECRET_WHOLE = /^(pass|pwd|auth|sig|sid|otp|pin)$|sid$/;

/** Whether a field with this name holds a secret or a session id (never logged). */
export function isSecretField(name: string): boolean {
  const flat = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SECRET_PART.test(flat) || SECRET_WHOLE.test(flat);
}

/** A request body with every secret-looking field removed (the skill: "strip them from bodies"). */
export function withoutSecrets(value: unknown, depth = 0): unknown {
  if (depth > 20) return '[deep]';
  if (Array.isArray(value))
    return value.map((v) => withoutSecrets(v, depth + 1));
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!isSecretField(key) && !UNSAFE_KEYS.has(key))
      out[key] = withoutSecrets(v, depth + 1);
  }
  return out;
}

export class WideEvent {
  readonly ref: string;
  readonly traceId: string;
  /** The work's OpenTelemetry span; undefined when tracing is off. */
  readonly span?: Span;
  private spanNameText?: string;
  private readonly fields: Record<string, unknown> = {};
  private readonly longTexts = new Map<string, string>();
  private readonly db: Timing = { calls: 0, total_ms: 0 };
  private readonly external: Record<string, ExternalTiming> = {};
  private readonly startedAt = performance.now();
  /** How long the process had been up when this work started (`process.uptime_ms`). */
  private readonly uptimeMs = Math.round(process.uptime() * 1000);
  /** Set by {@link write}: whether this is the first event the process writes. */
  private coldStart?: boolean;
  private finished = false;
  private spanEnded = false;
  private messageText?: string;

  constructor(
    readonly kind: EventKind,
    readonly service: ServiceFields,
    trace?: Trace,
  ) {
    this.span = openSpan(kind, trace);
    // With tracing on, the span's trace id is the reference: the caller's, or a new UUID v7.
    const traceId = this.span?.spanContext().traceId;
    const used = traceId
      ? { ref: dashed(traceId), traceId }
      : (trace ?? newTrace());
    this.ref = used.ref;
    this.traceId = used.traceId;
  }

  /** The span's name: the route pattern (`GET /v1/stories/:id`), never an address. */
  spanName(name: string): this {
    this.spanNameText = name;
    return this;
  }

  /**
   * A W3C `traceparent` for a call or message this work starts: this trace, with this work's
   * span as the parent when tracing is on. Sampled (`01`).
   */
  traceparent(): string {
    return traceparentFor(this.traceId, this.span?.spanContext().spanId);
  }

  /** Adds plain fields, merged into the groups already there. Never throws. */
  set(fields: LogFields): this {
    try {
      merge(this.fields, fields);
    } catch {
      // Logging never throws into business code.
    }
    return this;
  }

  /** A field already set (`'user.id'`). */
  get(path: string): unknown {
    return readPath(this.fields, path);
  }

  /** How it ended so far (undefined until someone says). */
  get outcome(): Outcome | undefined {
    return this.fields['outcome'] as Outcome | undefined;
  }

  /** Sets the outcome unless one is already set (`force` replaces it). */
  setOutcome(outcome: Outcome, { force = false } = {}): this {
    if (force || !this.fields['outcome']) this.fields['outcome'] = outcome;
    return this;
  }

  /**
   * Long text (hash unless error): decided when the event is written. In full under
   * `path` when the work ends in an error, an input refusal or a rate limit; otherwise only
   * `<path>_hash` (general key). `<path>_length` either way.
   */
  longText(path: string, value: string | undefined | null): this {
    if (typeof value === 'string') this.longTexts.set(path, value);
    return this;
  }

  /**
   * A sensitive value (Clerk's session id, the token) as a keyed hash under `path`, which must
   * end in `_hash`. Never plain, not on error.
   */
  sensitive(path: string, value: string | undefined | null): this {
    if (!path.endsWith('_hash')) return this;
    if (typeof value === 'string' && value) {
      try {
        this.set(atPath(path, logHash(value)));
      } catch {
        // never throws
      }
    }
    return this;
  }

  /** Records a failure: its outcome (default `error`) and `error.*`. */
  fail(error: ErrorFields, outcome: Outcome = 'error'): this {
    this.setOutcome(outcome, { force: true });
    return this.set({ error });
  }

  /** One SurrealDB query or function call. */
  recordDb(name: string, ms: number): void {
    const rounded = Math.round(ms);
    this.db.calls++;
    this.db.total_ms += rounded;
    if (!this.db.slowest || rounded > this.db.slowest.ms) {
      this.db.slowest = { name, ms: rounded };
    }
  }

  /** One call to Clerk, Bunny, Stripe or Resend; `status`: its HTTP status, or what went wrong. */
  recordExternal(name: string, ms: number, status?: number | string): void {
    const timing = (this.external[name] ??= { calls: 0, ms: 0 });
    timing.calls++;
    timing.ms += Math.round(ms);
    if (status !== undefined) timing.status = status;
  }

  /** The `db` group so far (for a search event). */
  dbTimings(): Timing | undefined {
    return this.db.calls ? structuredClone(this.db) : undefined;
  }

  /** Milliseconds since the event started. */
  elapsedMs(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  /** The short human summary (`POST /v1/stories 201 in 41 ms`). Never holds request data. */
  message(text: string): this {
    this.messageText = text;
    return this;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** The finished entry and its severity, without writing it (`write` writes it). */
  build(now: Date = new Date()): {
    severity: Severity;
    entry: Record<string, unknown>;
  } {
    const outcome = (this.fields['outcome'] as Outcome | undefined) ?? 'ok';
    const severity: Severity =
      outcome === 'error'
        ? 'ERROR'
        : outcome === 'rate_limited' || outcome === 'restarting'
          ? 'WARNING'
          : 'INFO';
    const body: Record<string, unknown> = structuredClone(this.fields);
    body['outcome'] = outcome;
    // The search terms live only on the separate search event.
    delete body['search'];
    const plain = PLAIN_LONG_TEXT.has(outcome);
    for (const [path, value] of this.longTexts) {
      const key = lastKey(path);
      const leaf = {
        [key]: plain ? value : undefined,
        [`${key}_hash`]: plain ? undefined : logHash(value),
        [`${key}_length`]: value.length,
      };
      const parent = path.slice(0, Math.max(0, path.lastIndexOf('.')));
      merge(body, parent ? atPath(parent, leaf) : leaf);
    }
    if (this.longTexts.size) {
      merge(body, { debug: { plain_content: plain } });
    }
    if (this.db.calls) merge(body, { db: this.db });
    // The job's whole time, start to written (Joel 25 Nov 2026): one field for every
    // job event, whoever writes it (the media worker, the workflow service's result writer).
    if (this.kind === 'job')
      merge(body, { job: { duration_ms: this.elapsedMs() } });
    merge(body, {
      process: { cold_start: this.coldStart, uptime_ms: this.uptimeMs },
    });
    if (Object.keys(this.external).length) {
      merge(body, { external: this.external });
    }
    const trace = cloudTrace(this.traceId);
    const ordered: Record<string, unknown> = {
      event: this.kind,
      ref: this.ref,
      ...(trace ? { [TRACE_FIELD]: trace } : {}),
      service: this.service,
    };
    merge(ordered, body);
    const message =
      this.messageText ?? `${this.kind} ${outcome} in ${this.elapsedMs()} ms`;
    let entry = logEntry(severity, message, ordered, now);
    if (plain && bytes(entry) > MAX_ENTRY_BYTES) {
      entry = this.cut(entry);
    }
    return { severity, entry };
  }

  /**
   * Writes the event once (later calls do nothing). Never throws, never awaits: a failed write
   * can't fail, slow or change the request.
   */
  write(): void {
    if (this.finished) return;
    this.finished = true;
    this.coldStart = !eventWritten;
    eventWritten = true;
    try {
      const { severity, entry } = this.build();
      emit(severity, entry);
    } catch {
      countFailedLogWrite();
    }
    this.endSpan();
  }

  /**
   * Ends the span with the plain, low-variety fields only (the logs' data classes): the
   * method, route pattern, status, outcome, error type and code, job name, and the cold start
   * and uptime. {@link write} ends it; call this first only when the span's part of the work ends
   * before the event is written (the website's proxy, whose event waits for the page). Only the
   * first call counts; never throws.
   */
  endSpan(): void {
    const span = this.span;
    if (!span || this.spanEnded) return;
    this.spanEnded = true;
    try {
      const outcome = this.outcome ?? 'ok';
      const jobName = this.get('job.name');
      span.updateName(
        this.spanNameText ??
          (this.kind === 'job' && typeof jobName === 'string'
            ? `job ${jobName}`
            : this.kind),
      );
      const attributes: Attributes = { outcome };
      for (const path of [
        'http.method',
        'http.route',
        'http.status_code',
        'error.type',
        'error.code',
        'job.name',
      ]) {
        const value = this.get(path);
        if (typeof value === 'string' || typeof value === 'number') {
          attributes[path] = value;
        }
      }
      // Whether this was the instance's first piece of work, and how long it had been up.
      if (this.coldStart !== undefined) {
        attributes['process.cold_start'] = this.coldStart;
      }
      attributes['process.uptime_ms'] = this.uptimeMs;
      span.setAttributes(attributes);
      if (outcome === 'error') span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    } catch {
      // never throws
    }
  }

  /** Cuts plain long text, longest first, until the entry fits {@link MAX_ENTRY_BYTES}. */
  private cut(entry: Record<string, unknown>): Record<string, unknown> {
    const cutFields: string[] = [];
    const paths = [...this.longTexts.keys()].sort(
      (a, b) =>
        (this.longTexts.get(b)?.length ?? 0) -
        (this.longTexts.get(a)?.length ?? 0),
    );
    for (const path of paths) {
      const over = bytes(entry) - MAX_ENTRY_BYTES;
      if (over <= 0) break;
      const value = readPath(entry, path);
      if (typeof value !== 'string') continue;
      // Characters can be up to 4 bytes in UTF-8: cut generously, then check again.
      const keep = Math.max(0, value.length - over - 1024);
      merge(entry, atPath(path, value.slice(0, keep)));
      cutFields.push(path);
    }
    if (cutFields.length) {
      merge(entry, { debug: { truncated_fields: cutFields } });
    }
    if (bytes(entry) <= MAX_ENTRY_BYTES) return entry;
    // Still too long (not long text): keep only what finds and explains the request.
    const keep = [
      'severity',
      'message',
      'timestamp',
      'event',
      'ref',
      TRACE_FIELD,
      'service',
      'process',
      'http',
      'action',
      'outcome',
      'error',
    ];
    const small: Record<string, unknown> = {};
    for (const key of keep) if (key in entry) small[key] = entry[key];
    small['debug'] = { oversized: true };
    return small;
  }
}

const lastKey = (path: string) => path.slice(path.lastIndexOf('.') + 1);

const storage = new AsyncLocalStorage<WideEvent>();

/** Starts a wide event. Pass it down with {@link runWithEvent}. */
export function startEvent(
  kind: EventKind,
  service: ServiceFields | string,
  trace?: Trace,
): WideEvent {
  return new WideEvent(
    kind,
    typeof service === 'string' ? serviceFields(service) : service,
    trace,
  );
}

/** Runs `work` with `event` as the current event (for the code it calls, however deep). */
export function runWithEvent<T>(event: WideEvent, work: () => T): T {
  return storage.run(event, work);
}

/** The request's or job's event, if the code runs inside one. */
export function currentEvent(): WideEvent | undefined {
  return storage.getStore();
}

/**
 * A fact about the current work: a field on its event while there is one still open
 * (lines inside a request are folded into it). Otherwise its own line: for background work outside
 * any request, or for work that goes on after its request's event was written (the caller hung
 * up), in which case the line carries that request's `ref`, trace and service so it still joins.
 */
export function note(
  fields: LogFields,
  line: { severity: Severity; message: string },
): void {
  const event = currentEvent();
  if (event && !event.isFinished) {
    event.set(fields);
    return;
  }
  ownLine(fields, line);
}

/**
 * One line of its own, carrying the current (or already written) request's or job's `ref`, trace
 * and service when there is one, so it still joins that work's event. Never throws.
 */
function ownLine(
  fields: LogFields,
  line: { severity: Severity; message: string },
): void {
  const event = currentEvent();
  try {
    const entry: Record<string, unknown> = {};
    if (event) {
      const trace = cloudTrace(event.traceId);
      merge(entry, {
        ref: event.ref,
        ...(trace ? { [TRACE_FIELD]: trace } : {}),
        service: event.service,
      });
    }
    merge(entry, fields);
    emit(line.severity, logEntry(line.severity, line.message, entry));
  } catch {
    countFailedLogWrite();
  }
}

/**
 * What happens after a retry's last try (the retries rule, Joel, 2026-11-27, retries-cap.html):
 * - `gave_up`: nothing tries again on its own; a person was told, or a developer must look;
 * - `nightly_cleanup`: the nightly clean-up (apps/housekeeping) picks it up;
 * - `keeps_trying`: a duty that must finish, or finding the way back (kinds 3 and 4): it carries
 *   on, slowly, and this line repeats at every failure from the third on.
 */
export type RetryThen = 'gave_up' | 'nightly_cleanup' | 'keeps_trying';

export interface RetryLimit {
  /** What was being tried, snake_case: `conflicting_save`, `media_job`, `pending_deletion`… */
  what: string;
  /** The record's id (a job, a queued deletion, a chore's item): ids only, never personal data. */
  id?: string;
  /** How many tries were made in all, the first included. */
  tries: number;
  then: RetryThen;
}

/**
 * The fields of the one shared "retries ran out" line ({@link writeRetryLimit}):
 * `event: "retry_limit"` and `retry { what, id, tries, then }`. For a line that is written
 * anyway (the media worker's failed certificate renewal) and gains them from its third failure.
 */
export function retryLimitFields(limit: RetryLimit): LogFields {
  return {
    event: 'retry_limit',
    retry: {
      what: limit.what,
      ...(limit.id ? { id: limit.id } : {}),
      tries: limit.tries,
      then: limit.then,
    },
  };
}

/**
 * The one ERROR line every "the tries ran out" writes (Joel, 2026-11-27: "for now just
 * log"; one shape, so a single Axiom monitor can watch `event == "retry_limit"` later). Always a
 * line of its own, even inside a request or job (like the immediate unexpected-error line), with
 * that work's `ref`, so it can be found without reading every event. Never throws.
 */
export function writeRetryLimit(limit: RetryLimit): void {
  const message =
    limit.then === 'keeps_trying'
      ? `Still failing after ${limit.tries} tries, still trying: ${limit.what}`
      : `Gave up after ${limit.tries} tries: ${limit.what}`;
  ownLine(retryLimitFields(limit), { severity: 'ERROR', message });
}

/**
 * The trace id of the current request or job as a Pub/Sub message attribute (`traceparent`,
 * W3C format), for a job this work puts on a queue. Empty outside any event.
 */
export function traceAttributes(): Record<string, string> {
  const event = currentEvent();
  return event ? { traceparent: event.traceparent() } : {};
}

/**
 * The trace id of the current request or job as a `media-jobs` message's `traceId` field
 * (LG-11 A, Joel 30 Nov 2026; libs/contracts worker.yaml `MediaJob`): Dapr's Pub/Sub component
 * drops message attributes, so the worker reads the trace from the message itself
 * (`traceFromId`). Empty outside any event: the worker then starts a new trace.
 */
export function traceIdField(): { traceId?: string } {
  const event = currentEvent();
  return event ? { traceId: event.traceId } : {};
}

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
  const span = childSpan(event, `db ${name}`, {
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
  const span = childSpan(event, operation ? `${name} ${operation}` : name, {
    'external.service': name,
    ...(operation ? { 'external.operation': operation } : {}),
  });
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

/** Who searched: written only as keyed hashes with the search-only key. */
export interface Searcher {
  ip?: string;
  email?: string;
  userId?: string;
  /** Plain: shared by many people. */
  role?: string;
  /** Plain (bot detection, Joel 23 Nov). */
  userAgent?: string;
}

export interface SearchEventInput {
  service: ServiceFields | string;
  /** The route template (`/v1/stories`), never the address with its terms. */
  route?: string;
  durationMs: number;
  outcome: Outcome;
  action?: string;
  search: {
    q?: string;
    tags?: string[];
    filters?: Record<string, unknown>;
    result_count?: number;
  };
  who: Searcher;
  db?: {
    calls: number;
    total_ms: number;
    slowest?: { name: string; ms: number };
  };
}

/**
 * The separate search event (Joel 24 Nov 2026): the terms, filters, result count,
 * timing and outcome plain; who searched only as `hs1:` hashes (`client.ip_hash`,
 * `user.email_hash`, `user.id_hash`), never plain, not on error. No `ref`, no trace field, no
 * session or token hash, no account age: nothing joins it to the request's own event.
 */
export function searchEntry(
  input: SearchEventInput,
  now: Date = new Date(),
): { severity: Severity; entry: Record<string, unknown> } {
  const { who } = input;
  const kind = clientKind(who.userAgent);
  const client: Record<string, unknown> = {
    ip_hash: who.ip ? searchHash(who.ip) : undefined,
    user_agent: who.userAgent,
    browser: kind.browser,
    os: kind.os,
    device: kind.device,
  };
  const user: Record<string, unknown> = {
    id_hash: who.userId ? searchHash(who.userId) : undefined,
    role: who.role,
    email_hash: who.email ? searchHash(who.email) : undefined,
  };
  const fields: Record<string, unknown> = {
    event: 'search',
    service:
      typeof input.service === 'string'
        ? serviceFields(input.service)
        : input.service,
  };
  merge(fields, {
    http: { route: input.route, duration_ms: input.durationMs },
    client,
    user,
    action: input.action ?? 'story.search',
    outcome: input.outcome,
    search: input.search,
    db: input.db,
    debug: { plain_content: false },
  });
  for (const group of ['client', 'user'] as const) {
    if (isObject(fields[group]) && !Object.keys(fields[group]).length) {
      delete fields[group];
    }
  }
  const count = input.search.result_count;
  const message = `search ${count ?? '?'} results in ${input.durationMs} ms`;
  const severity: Severity = input.outcome === 'error' ? 'ERROR' : 'INFO';
  return { severity, entry: logEntry(severity, message, fields, now) };
}

/** Writes the search event. Never throws. */
export function writeSearchEvent(input: SearchEventInput): void {
  try {
    const { severity, entry } = searchEntry(input);
    emit(severity, entry);
  } catch {
    countFailedLogWrite();
  }
}

/**
 * The immediate unexpected-error line (Error Reporting reads `stack_trace`), with the request's
 * `ref` and any plain `fields` that place it (the website's route and Next's digest). Written the
 * moment the error is caught; the wide event follows when the request ends.
 */
export function writeErrorLine(
  err: unknown,
  {
    ref,
    traceId,
    fields,
  }: { ref?: string; traceId?: string; fields?: LogFields } = {},
): void {
  try {
    const type = err instanceof Error ? err.name : 'Error';
    const trace = traceId ? cloudTrace(traceId) : undefined;
    const body: Record<string, unknown> = {
      event: 'error',
      ...(ref ? { ref } : {}),
      ...(trace ? { [TRACE_FIELD]: trace } : {}),
    };
    if (fields) merge(body, fields);
    body['stack_trace'] = err instanceof Error ? err.stack : String(err);
    const entry = logEntry('ERROR', `${type}: unexpected error`, body);
    emit('ERROR', entry);
  } catch {
    countFailedLogWrite();
  }
}

/** What a browser's error report says went wrong. */
export type ErrorReportKind = 'browser_crash' | 'no_answer';

export interface ErrorReportInput {
  service: ServiceFields | string;
  /** The reference the person was shown: a UUID v7 the browser made. */
  reference: string;
  /** The page's path, never its query (which can hold search words). */
  route: string;
  kind: ErrorReportKind;
  client: { ip?: string; userAgent?: string };
}

/**
 * The browser's small report of a failure the servers couldn't see (Joel 22–24 Nov
 * 2026): `event: "error_report"` with the person's reference as its `ref` (and the trace field),
 * so searching the reference finds it; the page's route and the kind (`browser_crash`,
 * `no_answer`); who sent it, plain like every request's `client`. Nothing else: the browser
 * never sends details of an error. Never throws.
 */
export function writeErrorReport(
  input: ErrorReportInput,
  now: Date = new Date(),
): void {
  try {
    const traceId = input.reference.replace(/-/g, '');
    const trace = cloudTrace(traceId);
    const kind = clientKind(input.client.userAgent);
    const fields: Record<string, unknown> = {
      event: 'error_report',
      ref: input.reference,
      ...(trace ? { [TRACE_FIELD]: trace } : {}),
      service:
        typeof input.service === 'string'
          ? serviceFields(input.service)
          : input.service,
    };
    merge(fields, {
      report: { route: input.route, kind: input.kind },
      client: {
        ip: input.client.ip,
        user_agent: input.client.userAgent,
        browser: kind.browser,
        os: kind.os,
        device: kind.device,
      },
    });
    emit(
      'WARNING',
      logEntry('WARNING', `browser reported ${input.kind}`, fields, now),
    );
  } catch {
    countFailedLogWrite();
  }
}
