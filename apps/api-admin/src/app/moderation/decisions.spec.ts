import { ConflictException } from '@nestjs/common';
import { DatabaseQueryError } from '@heisreal/database';
import { decisionProblem } from './decisions';

/**
 * The database's answers to a decision as problems. A clash that is still there after the
 * retries (the database's own "can be retried" conflict) can't be made on purpose from the
 * integration tests: three conflicts in a row need three racing writers timed to the
 * millisecond. So its mapping is checked here.
 */
describe('decisionProblem', () => {
  const dbError = (message: string) =>
    new DatabaseQueryError(message, 0, 'decide');

  it('says another moderator decided only when the database says so (SB25; REQ-MOD-062)', () => {
    const decided = decisionProblem(
      dbError('An error occurred: moderation_cmd:decided'),
    );
    expect(decided).toBeInstanceOf(ConflictException);
    expect((decided as ConflictException).getResponse()).toMatchObject({
      code: 'already_decided',
    });
  });

  it('a database clash still there after its retries is the normal error, never "another moderator has already decided" (SB25)', () => {
    const clash = dbError(
      'Transaction conflict: Resource busy. This transaction can be retried',
    );
    expect(decisionProblem(clash)).toBe(clash);
  });
});
