import {
  type ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ProblemException, ProblemFilter } from '@heisreal/http';

const coded = (exception: HttpException) => {
  const reply = exception.getResponse();
  return typeof reply === 'object' && reply !== null && 'code' in reply;
};

/**
 * Every error as an RFC 9457 problem, through libs/http's filter like the other services: status
 * titles, never a message that could quote the request, and the immediate error line for an
 * unexpected 500. One addition for WES-3: Nest's own 400 (a malformed JSON body) answers with the
 * route's one 400 code, `bad_request`.
 */
@Catch()
export class ShellProblemFilter extends ProblemFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const malformed =
      exception instanceof HttpException &&
      exception.getStatus() === HttpStatus.BAD_REQUEST &&
      !coded(exception);
    super.catch(
      malformed
        ? new ProblemException(
            HttpStatus.BAD_REQUEST,
            'bad_request',
            'Bad request',
          )
        : exception,
      host,
    );
  }
}
