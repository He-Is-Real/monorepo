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
]);
const FIELDS: ReadonlySet<string> = new Set(['reference', 'route', 'kind']);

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

/** The contract's `ErrorReport`: `{ reference, route, kind }`, nothing else. */
function parseReport(body: unknown): {
  reference: string;
  route: string;
  kind: ErrorReportKind;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('', 'a JSON object');
  }
  const b = body as Record<string, unknown>;
  // The whole report is refused, not the unknown field by name: a field name is the sender's
  // text, and the refusal's field names go in the log.
  if (Object.keys(b).some((k) => !FIELDS.has(k))) {
    throw invalid('', 'only reference, route and kind');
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
      'browser_crash, no_answer, player_lingered or player_restored',
    );
  }
  return { reference, route, kind: kind as ErrorReportKind };
}

/**
 * `POST /v1/error-reports` (Joel 22–24 Nov 2026): the browser's small report of a
 * failure our servers couldn't see, a crash in our JavaScript or a call that got no answer, and
 * (CPF3 A, Joel 2026-12-11) a player frame left in a hidden page: still there after 1 s, or
 * loading its player again. It writes one `event: "error_report"` line with the report's
 * reference (WARNING; ERROR for the two player kinds), and stores nothing,
 * so it answers while the database is restarting too.
 * Anyone may send one, signed in or not; it's rate-limited per address (`errorReports`). Server
 * errors are never reported this way: the servers log those themselves.
 */
@NoRoleRequired(
  'The browser reports its own crashes, unanswered calls and stuck players, signed in or not; ids only',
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
