import {
  type ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { admittedTo } from '@heisreal/auth';
import { DatabaseAvailability } from '@heisreal/database';
import {
  bodyIsNeverLogged,
  errorKindText,
  type Problem,
  ProblemFilter,
} from '@heisreal/http';
import { hasRole } from '@heisreal/roles';
import type { Request } from 'express';
import { cleanCause } from './clean-cause';

/**
 * api-admin's errors tell signed-in staff why: a problem's `cause`, in the log's words
 * (REQ-ERR-051). Only a request the role guard has already let through to a route for Moderators
 * or higher gets one; anyone else, and any failure before that, gets the shared filter's answer.
 * It never starts a sign-in check itself.
 */
@Catch()
export class StaffProblemFilter extends ProblemFilter {
  constructor(@Optional() database?: DatabaseAvailability) {
    super(database);
  }

  protected override causeOf(
    exception: unknown,
    problem: Readonly<Problem>,
    host: ArgumentsHost,
  ): string | undefined {
    // A sign-in can still end after the guard (the database refuses it): that caller is signed out.
    if (problem.status === HttpStatus.UNAUTHORIZED) return undefined;
    const request = host.switchToHttp().getRequest<Request>();
    const minimum = admittedTo(request);
    if (!minimum || !hasRole(minimum, 'Moderator')) return undefined;
    try {
      const why = wordsOf(
        exception,
        bodyIsNeverLogged(request) ? errorKindText : undefined,
      );
      return why ? cleanCause(why, request.headers.authorization) : undefined;
    } catch {
      // Something thrown that can't be put into words: the answer goes without a cause.
      return undefined;
    }
  }
}

/**
 * Why, in the log's words: for a failure we foresaw, the message its exception carries as its
 * `cause` (none on a refusal of what someone sent); for any other error its name and message.
 * `ofError` replaces an error's own words, which may quote what was sent or stored: on a route
 * whose body is never logged, its type and code (libs/http `wideEvents`).
 */
function wordsOf(
  exception: unknown,
  ofError?: (err: unknown) => string,
): string | undefined {
  if (exception instanceof HttpException) {
    const { cause } = exception;
    if (cause === undefined) return undefined;
    if (ofError && typeof cause !== 'string') return ofError(cause);
    return cause instanceof Error ? cause.message || cause.name : String(cause);
  }
  if (ofError) return ofError(exception);
  if (!(exception instanceof Error)) return String(exception);
  return exception.message
    ? `${exception.name}: ${exception.message}`
    : exception.name;
}
