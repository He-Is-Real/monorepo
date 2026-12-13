import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Module,
  Post,
  Req,
} from '@nestjs/common';
import { AvailableWithoutDatabase } from '@heisreal/database';
import { canonicalIp, ProblemException } from '@heisreal/http';
import {
  currentEvent,
  type ErrorReportKind,
  type RecorderNotStarted,
  writeErrorReport,
} from '@heisreal/logging/event';
import { NoRoleRequired } from '@heisreal/roles';
import type { Request } from 'express';

/** A UUID v7, as the browser makes them. */
const REFERENCE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A page's path: no query or fragment (a query can hold search words). */
const ROUTE = /^\/[^?#\s]{0,299}$/;
const KINDS: ReadonlySet<string> = new Set<ErrorReportKind>([
  'browser_crash',
  'no_answer',
  'player_lingered',
  'player_restored',
  'recorder_not_started',
]);
const FIELDS: ReadonlySet<string> = new Set([
  'reference',
  'route',
  'kind',
  'recorder',
]);

/** The contract's `RecorderNotStarted` (BR26 A): fixed values only, never a device's name. */
const OUTCOMES: ReadonlySet<string> = new Set([
  'denied',
  'missing',
  'no_camera',
  'no_microphone',
  'not_found',
  'busy',
  'unsupported',
]);
const ERROR_NAMES: ReadonlySet<string> = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'SecurityError',
  'NotFoundError',
  'DevicesNotFoundError',
  'OverconstrainedError',
  'ConstraintNotSatisfiedError',
  'NotReadableError',
  'TrackStartError',
  'AbortError',
  'TypeError',
  'InvalidStateError',
  'NotSupportedError',
  'other',
]);
const RECORDER_FIELDS: ReadonlySet<string> = new Set([
  'outcome',
  'errorName',
  'cameraListed',
  'microphoneListed',
]);

/**
 * This route's path. Its request body is never logged (`apiUserWideEvents`), not even when
 * refused or rate-limited: an exception to "refusals log the body" (coordinator
 * decision, Codex review of #286), because anyone may call it and could otherwise write their
 * own text into our logs. A refusal logs only fixed metadata: the failed field names and checks.
 */
export const ERROR_REPORTS_PATH = '/v1/error-reports';

const invalid = (pointer: string, message: string) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [{ pointer, message }],
  );

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The contract's `RecorderNotStarted`: `{ outcome, errorName?, cameraListed?, microphoneListed? }`. */
function parseRecorder(r: unknown): RecorderNotStarted {
  // Unknown fields refuse the whole part, never by name (the sender's text).
  if (!isObject(r) || Object.keys(r).some((k) => !RECORDER_FIELDS.has(k))) {
    throw invalid(
      '/recorder',
      'only outcome, errorName, cameraListed and microphoneListed',
    );
  }
  const { outcome, errorName, cameraListed, microphoneListed } = r;
  if (typeof outcome !== 'string' || !OUTCOMES.has(outcome)) {
    throw invalid('/recorder/outcome', 'a known outcome');
  }
  if (
    errorName !== undefined &&
    (typeof errorName !== 'string' || !ERROR_NAMES.has(errorName))
  ) {
    throw invalid('/recorder/errorName', 'a known error name, or other');
  }
  if (cameraListed !== undefined && typeof cameraListed !== 'boolean') {
    throw invalid('/recorder/cameraListed', 'true or false');
  }
  if (microphoneListed !== undefined && typeof microphoneListed !== 'boolean') {
    throw invalid('/recorder/microphoneListed', 'true or false');
  }
  return { outcome, errorName, cameraListed, microphoneListed };
}

/**
 * The contract's `ErrorReport`: `{ reference, route, kind }`, plus `recorder` with, and only with,
 * `recorder_not_started`; nothing else.
 */
function parseReport(body: unknown): {
  reference: string;
  route: string;
  kind: ErrorReportKind;
  recorder?: RecorderNotStarted;
} {
  if (!isObject(body)) throw invalid('', 'a JSON object');
  const b = body;
  // The whole report is refused, not the unknown field by name: a field name is the sender's
  // text, and the refusal's field names go in the log.
  if (Object.keys(b).some((k) => !FIELDS.has(k))) {
    throw invalid('', 'only reference, route, kind and recorder');
  }
  const { reference, route, kind } = b;
  if (typeof reference !== 'string' || !REFERENCE.test(reference)) {
    throw invalid('/reference', 'a UUID v7');
  }
  if (typeof route !== 'string' || !ROUTE.test(route)) {
    throw invalid('/route', "the page's path");
  }
  if (typeof kind !== 'string' || !KINDS.has(kind)) {
    throw invalid(
      '/kind',
      'browser_crash, no_answer, player_lingered, player_restored or recorder_not_started',
    );
  }
  if ((kind === 'recorder_not_started') !== (b['recorder'] !== undefined)) {
    throw invalid('/recorder', 'with, and only with, recorder_not_started');
  }
  return {
    reference,
    route,
    kind: kind as ErrorReportKind,
    ...(b['recorder'] !== undefined
      ? { recorder: parseRecorder(b['recorder']) }
      : {}),
  };
}

/**
 * `POST /v1/error-reports` (Joel 22–24 Nov 2026): the browser's small report of a
 * failure our servers couldn't see, a crash in our JavaScript or a call that got no answer, and
 * (CPF3 A, Joel 2026-12-11) a player frame left in a hidden page: still there after 1 s, or
 * loading its player again; and (BR26 A, Joel 2026-12-13) a recorder that couldn't start, with
 * its outcome, error name and which devices were listed. It writes one `event: "error_report"` line with the report's
 * reference (WARNING; ERROR for the two player kinds), and stores nothing,
 * so it answers while the database is restarting too.
 * Anyone may send one, signed in or not; it's rate-limited per address (`errorReports`). Server
 * errors are never reported this way: the servers log those themselves.
 */
@NoRoleRequired(
  'The browser reports its own crashes, unanswered calls, stuck players and recorders that could not start, signed in or not; ids and fixed values only',
)
@AvailableWithoutDatabase()
@Controller(ERROR_REPORTS_PATH.slice(1))
export class ErrorReportsController {
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  sendErrorReport(@Req() req: Request, @Body() body: unknown): void {
    const report = parseReport(body);
    currentEvent()?.set({ action: 'error_report.send' });
    writeErrorReport({
      service: currentEvent()?.service ?? 'api-user',
      ...report,
      client: {
        ip: canonicalIp(req.ip) ?? req.ip,
        userAgent: req.headers['user-agent'],
      },
    });
  }
}

@Module({ controllers: [ErrorReportsController] })
export class ErrorReportsModule {}
