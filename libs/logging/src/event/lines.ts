import {
  countFailedLogWrite,
  type LogFields,
  logEntry,
  type ServiceFields,
  serviceFields,
  type Severity,
} from '../index';
import { merge } from './field-tree';
import { emit } from './sinks';
import { cloudTrace, TRACE_FIELD } from './trace';
import { clientKind } from './user-agent';
import { currentEvent } from './wide-event';

/**
 * The lines written beside the wide events: a fact folded into the current event or written on its
 * own, the "retries ran out" line, the immediate unexpected-error line and the browser's error
 * report.
 */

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
export type ErrorReportKind =
  | 'browser_crash'
  | 'no_answer'
  | 'player_lingered'
  | 'player_restored'
  | 'recorder_not_started';

/**
 * Why the recorder couldn't start (BR26 A, Joel 2026-12-13): the outcome the person was shown,
 * the browser's error name from a fixed list, and whether a camera and a microphone were listed.
 * Never a device's name or id.
 */
export interface RecorderNotStarted {
  outcome: string;
  errorName?: string;
  cameraListed?: boolean;
  microphoneListed?: boolean;
}

/**
 * A player frame left in a hidden page is an ERROR (CPF3 A, Joel 2026-12-11): a person may hear
 * or see a story they left. The others stay WARNING.
 */
const ERROR_REPORT_SEVERITY: Record<ErrorReportKind, 'WARNING' | 'ERROR'> = {
  browser_crash: 'WARNING',
  no_answer: 'WARNING',
  player_lingered: 'ERROR',
  player_restored: 'ERROR',
  recorder_not_started: 'WARNING',
};

export interface ErrorReportInput {
  service: ServiceFields | string;
  /**
   * A UUID v7 the browser made: the reference the person was shown, or for a player report
   * (shown to nobody) a new one for that report.
   */
  reference: string;
  /** The page's path, never its query (which can hold search words). */
  route: string;
  kind: ErrorReportKind;
  /** Only with `recorder_not_started`. */
  recorder?: RecorderNotStarted;
  client: { ip?: string; userAgent?: string };
}

/**
 * The browser's small report of a failure the servers couldn't see (Joel 22–24 Nov
 * 2026): `event: "error_report"` with the person's reference as its `ref` (and the trace field),
 * so searching the reference finds it; the page's route and the kind (`browser_crash`,
 * `no_answer`, `player_lingered`, `player_restored`, `recorder_not_started` with its `recorder`
 * part); who sent it, plain like every request's
 * `client`. Nothing else: the browser never sends details of an error. WARNING, except the two
 * player kinds at ERROR (`ERROR_REPORT_SEVERITY`). Never throws.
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
      report: {
        route: input.route,
        kind: input.kind,
        ...(input.recorder
          ? {
              recorder: {
                outcome: input.recorder.outcome,
                error_name: input.recorder.errorName,
                camera_listed: input.recorder.cameraListed,
                microphone_listed: input.recorder.microphoneListed,
              },
            }
          : {}),
      },
      client: {
        ip: input.client.ip,
        user_agent: input.client.userAgent,
        browser: kind.browser,
        os: kind.os,
        device: kind.device,
      },
    });
    const severity = ERROR_REPORT_SEVERITY[input.kind];
    emit(
      severity,
      logEntry(severity, `browser reported ${input.kind}`, fields, now),
    );
  } catch {
    countFailedLogWrite();
  }
}
