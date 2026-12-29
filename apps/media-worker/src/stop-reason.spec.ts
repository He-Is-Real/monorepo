import { type Stage, StartError, stopReason } from './stop-reason';

/**
 * What the `stopped` line may say (the writing-logs skill): our own words, or a few checked facts
 * about anyone else's error. Text from an answer never gets in, wherever a library puts it.
 */
describe('why the worker stopped', () => {
  const MARKER = 'text-from-an-answer';

  it('gives our own start-up failures in their own words', () => {
    expect(
      stopReason(new StartError('GCP_PROJECT is missing'), 'settings'),
    ).toEqual({ code: 'GCP_PROJECT is missing' });
  });

  it('names the stage, the class, the code, the status and Google’s service, and nothing from the answer', () => {
    class GaxiosError extends Error {}
    const err = Object.assign(
      new GaxiosError(MARKER, { cause: new Error(MARKER) }),
      {
        name: MARKER,
        stack: `Error: ${MARKER}\n    at ${MARKER}`,
        code: 403,
        status: 403,
        response: { status: 403, data: { error_description: MARKER } },
        config: {
          url: `https://cloudresourcemanager.googleapis.com/v1/projects/${MARKER}`,
        },
      },
    );
    const reason = stopReason(err, 'secrets');
    expect(reason).toEqual({
      code: 'failed_in_secrets',
      error: { type: 'GaxiosError', code: 403 },
      http: { status_code: 403 },
      detail: 'cloudresourcemanager.googleapis.com',
    });
  });

  it.each<[string, unknown, Stage, Record<string, unknown>]>([
    [
      'a text code, status and address nobody knows',
      Object.assign(new Error(MARKER), {
        code: MARKER,
        status: MARKER,
        config: { url: `https://${MARKER}.example/` },
      }),
      'sign_in',
      { code: 'failed_in_sign_in', error: { type: 'Error' } },
    ],
    [
      'something thrown that is no error',
      MARKER,
      'running',
      { code: 'failed_in_running', error: { type: 'string' } },
    ],
    [
      'an address the network cannot find',
      Object.assign(new Error(MARKER), { code: 'ENOTFOUND' }),
      'secrets',
      {
        code: 'failed_in_secrets',
        error: { type: 'Error', code: 'ENOTFOUND' },
      },
    ],
    [
      'a system error',
      Object.assign(new Error(MARKER), { code: 'ENOENT' }),
      'sign_in',
      { code: 'failed_in_sign_in', error: { type: 'Error', code: 'ENOENT' } },
    ],
  ])('writes only what it knows of: %s', (_what, err, stage, expected) => {
    expect(stopReason(err, stage)).toEqual(expected);
  });
});
