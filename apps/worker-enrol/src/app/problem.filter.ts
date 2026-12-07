import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import { sendProblem, sendServerError } from '@heisreal/http';
import type { Response } from 'express';

/**
 * Every error as an RFC 9457 problem, like the other services. libs/http's filter is not used:
 * its database-restarting answer means nothing here, as this service has no database. An
 * unexpected failure is libs/http's generic server error, exactly what a rate-limited caller
 * gets (REQ-LIM-019), so the two can't be told apart.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (!(exception instanceof HttpException)) return sendServerError(res);
    const status = exception.getStatus();
    const reply = exception.getResponse();
    sendProblem(
      res,
      typeof reply === 'object' && reply !== null && 'code' in reply
        ? { ...(reply as Record<string, unknown>), status }
        : // Nest's own (a malformed JSON body, an unknown route): status and title only.
          { type: 'about:blank', title: exception.message, status },
    );
  }
}
