import {
  startEvent,
  writeErrorReport,
  writeRetryLimit,
  writeSearchEvent,
} from './event';
import { LOG_FIELDS, MAX_LOG_FIELDS, unlistedLogFields } from './fields';
import { addLogSink } from './index';

describe("the logs' field budget (Axiom keeps 256 per dataset)", () => {
  it(`lists at most ${MAX_LOG_FIELDS} distinct fields`, () => {
    expect(new Set(LOG_FIELDS).size).toBe(LOG_FIELDS.length);
    expect(LOG_FIELDS.length).toBeLessThanOrEqual(MAX_LOG_FIELDS);
  });

  it("lists every field the library's own events, retry_limit lines and browser error reports write", () => {
    const entries: Record<string, unknown>[] = [];
    const remove = addLogSink({
      write: (_, entry) => void entries.push(entry),
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const event = startEvent('request', 'api-user');
      event.recordDb('story.get', 3);
      event.recordExternal('bunny', 12, 200);
      event.longText('request.body', '{}');
      event.sensitive('user.session_hash', 'sess_1');
      event.fail({ type: 'Error', code: 'x', retriable: false, message: 'm' });
      event.write();
      startEvent('job', 'media-worker').write();
      writeSearchEvent({
        service: 'api-public-read',
        route: '/v1/stories',
        durationMs: 4,
        outcome: 'ok',
        search: { q: 'hope', tags: [], result_count: 1 },
        who: { ip: '192.0.2.1', userAgent: 'Mozilla/5.0' },
      });
      writeRetryLimit({
        what: 'media_job',
        id: 'job_1',
        tries: 3,
        then: 'gave_up',
      });
      writeErrorReport({
        service: 'api-user',
        reference: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
        route: '/stories',
        kind: 'browser_crash',
        client: { ip: '192.0.2.1', userAgent: 'Mozilla/5.0' },
      });
      writeErrorReport({
        service: 'api-user',
        reference: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
        route: '/share',
        kind: 'recorder_not_started',
        recorder: {
          outcome: 'no_microphone',
          errorName: 'NotFoundError',
          cameraListed: true,
          microphoneListed: false,
        },
        client: {},
      });
    } finally {
      remove();
      vi.restoreAllMocks();
    }
    expect(unlistedLogFields(entries)).toEqual([]);
  });
});
