import { API_OPTIONS } from '@heisreal/http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { request as httpRequest } from 'node:http';

import { CLERK_CONFIG, parseClerkConfig } from '@heisreal/auth';
import { newTestClerk } from '@heisreal/auth/testing';
import { SURREAL } from '@heisreal/database';
import { TestDatabase } from '@heisreal/database/integration-testing';
import { Contract } from '@heisreal/contracts/testing';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import { AppModule } from '../src/app/app.module';
import { apiUserWideEvents } from '../src/app/wide-events';

/**
 * The browser's error reports (`POST /v1/error-reports`) through api-user's real
 * AppModule: no sign-in, one `event: "error_report"` log line with the person's reference, and
 * anything but `{ reference, route, kind }` refused without a line. Anyone may call it, so its
 * body is never logged, not even on a refusal (an exception to "refusals log long text in full", Codex review of #286): the
 * request's wide event keeps only the failed field names and checks.
 */
describe('api-user error reports', () => {
  let t: TestDatabase;
  let app: INestApplication;
  let url: string;
  const lines: Record<string, unknown>[] = [];

  beforeAll(async () => {
    t = await TestDatabase.create();
    const clerk = newTestClerk(t.keys, {
      namespace: t.namespace,
      database: t.database,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SURREAL)
      .useValue(await t.service('api_user'))
      .overrideProvider(CLERK_CONFIG)
      .useValue(
        parseClerkConfig({
          issuer: clerk.issuer,
          publicKeyPem: clerk.publicKeyPem,
          authorizedParties: clerk.authorizedParty,
        }),
      )
      .overrideProvider(SECRET_MANAGER_CLIENT)
      .useValue({})
      .overrideProvider(SECRETS_PROJECT)
      .useValue('test-project')
      .compile();
    app = moduleRef.createNestApplication({ ...API_OPTIONS, logger: false });
    app.use(apiUserWideEvents());
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await t?.close();
  });
  beforeEach(() => {
    lines.length = 0;
    const keep = (line: unknown) => {
      if (typeof line === 'string' && line.startsWith('{'))
        lines.push(JSON.parse(line) as Record<string, unknown>);
    };
    vi.spyOn(console, 'log').mockImplementation(keep);
    vi.spyOn(console, 'error').mockImplementation(keep);
  });
  afterEach(() => vi.restoreAllMocks());

  const send = (body: unknown, trace?: string) =>
    fetch(`${url}/v1/error-reports`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
        ...(trace
          ? { traceparent: `00-${trace.replace(/-/g, '')}-0123456789abcdef-01` }
          : {}),
      },
      body: JSON.stringify(body),
    });
  const reports = () => lines.filter((l) => l['event'] === 'error_report');
  /** The request's wide event with this trace, once written (after the answer has gone). */
  const requestEvent = async (trace: string) => {
    const find = () =>
      lines.find((l) => l['event'] === 'request' && l['ref'] === trace);
    await vi.waitFor(() => expect(find()).toBeDefined());
    return find() ?? {};
  };

  it('writes one line with the reference, the page and the kind, signed out', async () => {
    const reference = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d258';
    const res = await send({ reference, route: '/share', kind: 'no_answer' });
    expect(res.status).toBe(204);
    expect(reports()).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        ref: reference,
        report: { route: '/share', kind: 'no_answer' },
        client: expect.objectContaining({ browser: 'Firefox 140' }),
      }),
    ]);
  });

  // A player frame left in a hidden page (CPF3 A, Joel 2026-12-11): ERROR, with nothing but the
  // report's own reference, the page and the kind (never the player's signed address).
  it.each(['player_lingered', 'player_restored'])(
    'writes %s at ERROR, with only the reference, the page and the kind',
    async (kind) => {
      const reference = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d259';
      const trace = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d204';
      const res = await send(
        { reference, route: '/stories/a-story', kind },
        trace,
      );
      expect(res.status).toBe(204);
      expect(reports()).toEqual([
        expect.objectContaining({
          severity: 'ERROR',
          ref: reference,
          message: `browser reported ${kind}`,
          report: { route: '/stories/a-story', kind },
        }),
      ]);
      // The request's own event keeps no body, as for every report.
      expect((await requestEvent(trace))['request']).toBeUndefined();
      expect(JSON.stringify(lines)).not.toMatch(/token=|\/embed\//);
    },
  );

  it('keeps a crash and a call with no answer at WARNING', async () => {
    for (const kind of ['browser_crash', 'no_answer']) {
      const res = await send({
        reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d25a',
        route: '/',
        kind,
      });
      expect(res.status).toBe(204);
    }
    expect(reports().map((l) => l['severity'])).toEqual(['WARNING', 'WARNING']);
  });

  // The recorder couldn't start (BR26 A, Joel 2026-12-13): the browser's error name from a fixed
  // list, and whether a camera and a microphone were listed.
  // Never a device's name or id.
  it("writes a recorder that couldn't start at WARNING, with the error name and which devices were listed (REQ-ERR-048)", async () => {
    const reference = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d25b';
    const recorder = {
      errorName: 'NotFoundError',
      cameraListed: true,
      microphoneListed: false,
    };
    const res = await send({
      reference,
      route: '/share',
      kind: 'recorder_not_started',
      recorder,
    });
    expect(res.status).toBe(204);
    expect(reports()).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        ref: reference,
        message: 'browser reported recorder_not_started',
        report: {
          route: '/share',
          kind: 'recorder_not_started',
          recorder: {
            error_name: 'NotFoundError',
            camera_listed: true,
            microphone_listed: false,
          },
        },
      }),
    ]);
  });

  it('takes an empty recorder part, when the browser gave no error and listed nothing (REQ-ERR-048)', async () => {
    const res = await send({
      reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d25c',
      route: '/share',
      kind: 'recorder_not_started',
      recorder: {},
    });
    expect(res.status).toBe(204);
    expect(reports()).toEqual([
      expect.objectContaining({
        report: {
          route: '/share',
          kind: 'recorder_not_started',
          recorder: {},
        },
      }),
    ]);
  });

  it('refuses a recorder report with a device name, an unknown error name or field, or on another kind (REQ-ERR-048)', async () => {
    const base = {
      reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d25d',
      route: '/share',
      kind: 'recorder_not_started',
    };
    for (const body of [
      // No recorder part on its kind.
      base,
      { ...base, recorder: { label: 'USB webcam' } },
      { ...base, recorder: { deviceId: 'cam-usb' } },
      { ...base, recorder: { errorName: 'USB webcam' } },
      {
        ...base,
        recorder: { errorName: 'other', message: 'x' },
      },
      // What the person was shown isn't sent (BR26 A approved the error name and devices only).
      { ...base, recorder: { outcome: 'busy' } },
      { ...base, recorder: { cameraListed: 'yes' } },
      { ...base, recorder: 'busy' },
      // A recorder part on another kind.
      { ...base, kind: 'browser_crash', recorder: {} },
    ]) {
      const res = await send(body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
    }
    expect(reports()).toEqual([]);
    expect(JSON.stringify(lines)).not.toMatch(/USB webcam|cam-usb/);
  });

  // The contract's ErrorReport and the server agree: a body the schema takes gets 204, and one
  // it refuses gets 400 (`recorder` with, and only with, recorder_not_started).
  it('takes exactly the reports its contract describes (REQ-ERR-013, REQ-ERR-048)', async () => {
    const contract = new Contract('api-user.yaml');
    const reference = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d25e';
    const recorder = {
      errorName: 'NotAllowedError',
      cameraListed: true,
      microphoneListed: true,
    };
    for (const body of [
      { reference, route: '/', kind: 'browser_crash' },
      { reference, route: '/stories/a', kind: 'player_lingered' },
      { reference, route: '/share', kind: 'recorder_not_started', recorder },
      {
        reference,
        route: '/share',
        kind: 'recorder_not_started',
        recorder: {},
      },
      { reference, route: '/share', kind: 'recorder_not_started' },
      { reference, route: '/', kind: 'no_answer', recorder },
      {
        reference,
        route: '/share',
        kind: 'recorder_not_started',
        recorder: { ...recorder, outcome: 'denied' },
      },
      {
        reference,
        route: '/share',
        kind: 'recorder_not_started',
        recorder: { errorName: 'NotARealError' },
      },
    ]) {
      const res = await send(body);
      const fits = contract.requestProblems('POST', '/v1/error-reports', body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        fits.length ? 400 : 204,
      ]);
    }
  });

  it('refuses anything but a reference, a path and a known kind', async () => {
    for (const body of [
      { reference: 'not-a-uuid', route: '/', kind: 'browser_crash' },
      // A UUID v4 isn't one the browser makes.
      {
        reference: '3bb2b3aa-ef40-4364-8e17-8e519e0e9580',
        route: '/',
        kind: 'browser_crash',
      },
      {
        reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d258',
        route: '/stories?q=hope',
        kind: 'browser_crash',
      },
      {
        reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d258',
        route: '/',
        kind: 'server_error',
      },
      {
        reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d258',
        route: '/',
        kind: 'browser_crash',
        detail: 'TypeError: x is undefined',
      },
    ]) {
      const res = await send(body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
    }
    expect(reports()).toEqual([]);
  });

  it('never logs what a refused report said, only which checks failed', async () => {
    const said = 'Call 0800 000 000 now: free money';
    const unknownField = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d201';
    const res = await send(
      {
        reference: '0193a7c4-5e19-7d03-b2c4-91f0e7a6d258',
        route: '/',
        kind: 'browser_crash',
        [said]: said,
      },
      unknownField,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('free money');
    const badValue = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d202';
    const res2 = await send(
      { reference: said, route: '/', kind: 'no_answer' },
      badValue,
    );
    expect(res2.status).toBe(400);
    const events = [
      await requestEvent(unknownField),
      await requestEvent(badValue),
    ];
    expect(JSON.stringify(lines)).not.toContain('free money');
    expect(events.map((e) => [e['outcome'], e['input'], e['request']])).toEqual(
      [
        [
          'input_refused',
          { failed_fields: [''], failed_checks: ['invalid'] },
          undefined,
        ],
        [
          'input_refused',
          { failed_fields: ['reference'], failed_checks: ['invalid'] },
          undefined,
        ],
      ],
    );
  });

  it('never logs it either when the request names the whole address (absolute form)', async () => {
    const trace = '0193a7c4-5e19-7d03-b2c4-91f0e7a6d203';
    const body = JSON.stringify({
      reference: 'free money',
      route: '/',
      kind: 'no_answer',
    });
    const status = await new Promise<number | undefined>((done, fail) => {
      const req = httpRequest(
        url,
        {
          method: 'POST',
          // The request line carries the whole address, which Express routes like the path.
          path: `${url}/v1/error-reports`,
          headers: {
            'content-type': 'application/json',
            traceparent: `00-${trace.replace(/-/g, '')}-0123456789abcdef-01`,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => done(res.statusCode));
        },
      );
      req.on('error', fail);
      req.end(body);
    });
    expect(status).toBe(400);
    const event = await requestEvent(trace);
    expect(event['input']).toEqual({
      failed_fields: ['reference'],
      failed_checks: ['invalid'],
    });
    expect(JSON.stringify(lines)).not.toContain('free money');
  });
});
