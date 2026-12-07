import { type Attributes, type Span, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import {
  countFailedLogWrite,
  type LogFields,
  logEntry,
  type ServiceFields,
  serviceFields,
  type Severity,
} from '../index';
import { atPath, merge, readPath, removePath } from './field-tree';
import './instance';
import { logHash } from './keys';
import { emit } from './sinks';
import { openSpan } from './span';
import {
  cloudTrace,
  dashed,
  newTrace,
  type Trace,
  TRACE_FIELD,
  traceparentFor,
} from './trace';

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

/** An event's severity: ERROR for an error, WARNING for a rate limit or a restart, else INFO. */
function severityFor(outcome: Outcome): Severity {
  if (outcome === 'error') return 'ERROR';
  if (outcome === 'rate_limited' || outcome === 'restarting') return 'WARNING';
  return 'INFO';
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
  /** Fields never written, whoever sets them ({@link leaveOut}). */
  private readonly leftOut = new Set<string>();
  /** Set by {@link withhold}: the event is never written. */
  private withheld = false;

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

  /**
   * Never writes the field at `path`, even if it is set later (a rate-limited caller's address,
   * REQ-LIM-021: the line names the group, never the address).
   */
  leaveOut(path: string): this {
    this.leftOut.add(path);
    return this;
  }

  /**
   * The event is never written, and its span never ends, so nothing leaves the process: a
   * rate-limited caller's repeated refusals (WES-5, REQ-LIM-031). Use for nothing else; every
   * other event is kept (writing-logs, "No sampling").
   */
  withhold(): this {
    this.withheld = true;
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
    const severity = severityFor(outcome);
    const plain = PLAIN_LONG_TEXT.has(outcome);
    const trace = cloudTrace(this.traceId);
    const ordered: Record<string, unknown> = {
      event: this.kind,
      ref: this.ref,
      ...(trace ? { [TRACE_FIELD]: trace } : {}),
      service: this.service,
    };
    merge(ordered, this.body(outcome, plain));
    // Last, once everything is in: long text, timings and the process fields too.
    for (const path of this.leftOut) removePath(ordered, path);
    const message =
      this.messageText ?? `${this.kind} ${outcome} in ${this.elapsedMs()} ms`;
    let entry = logEntry(severity, message, ordered, now);
    if (plain && bytes(entry) > MAX_ENTRY_BYTES) {
      entry = this.cut(entry);
    }
    return { severity, entry };
  }

  /**
   * The event's own fields, after `event`, `ref`, the trace and `service`: what was set, the long
   * texts (in full when `plain`, else hashed), then the timings and the process.
   */
  private body(outcome: Outcome, plain: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = structuredClone(this.fields);
    body['outcome'] = outcome;
    // The search terms live only on the separate search event.
    delete body['search'];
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
    return body;
  }

  /**
   * Writes the event once (later calls do nothing). Never throws, never awaits: a failed write
   * can't fail, slow or change the request.
   */
  write(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.withheld) return;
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
