import {
  generateKeyPairSync,
  type KeyObject,
  sign,
  X509Certificate,
} from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { RATE_LIMIT_CLOCK, RATE_LIMITS_ACTIVE } from '@heisreal/http';
import { SECRET_MANAGER_CLIENT, SECRETS_PROJECT } from '@heisreal/secrets';
import {
  enrolmentRequest,
  gcsNewestRecords,
  isNewest,
  issueWorkerCertificate,
  keySha256,
  makeCaCertificate,
  type NewestRecords,
  newestOf,
  publicKeyLine,
  type Signer,
} from '@heisreal/worker-identity';
import { AppModule } from './app.module';
import { APP_OPTIONS, configure } from './configure';
import {
  ENROL_CONFIG,
  type EnrolConfig,
  NEWEST,
  outsideCalls,
  SIGNER,
} from './config';

// The real checks and certificate code; a local key stands in for the KMS key (same algorithm).
const p256 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const keySigner =
  (key: KeyObject): Signer =>
  async (data) =>
    sign('sha256', data, { key, dsaEncoding: 'der' });

async function authority() {
  const { publicKey, privateKey } = p256();
  const ca = new X509Certificate(
    await makeCaCertificate(
      {
        commonName: 'He Is Real test worker authority',
        publicKey,
        notBefore: new Date('2026-01-01T00:00:00Z'),
        notAfter: new Date('2036-01-01T00:00:00Z'),
      },
      keySigner(privateKey),
    ),
  );
  return { ca, signer: keySigner(privateKey) };
}

/** Cloud Storage's JSON API for the records bucket, in memory (generations, 404, 412). */
function storageApi(): typeof fetch {
  const objects = new Map<string, { body: string; generation: number }>();
  let generations = 0;
  const fetcher = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input));
    if (!init?.method || init.method === 'GET') {
      const name = decodeURIComponent(url.pathname.split('/o/')[1] ?? '');
      const found = objects.get(name);
      if (!found) return new Response('{}', { status: 404 });
      return new Response(found.body, {
        headers: { 'x-goog-generation': String(found.generation) },
      });
    }
    const name = url.searchParams.get('name') ?? '';
    const ifMatch = url.searchParams.get('ifGenerationMatch');
    if (
      ifMatch !== null &&
      ifMatch !== String(objects.get(name)?.generation ?? 0)
    ) {
      return new Response('{}', { status: 412 });
    }
    objects.set(name, { body: String(init.body), generation: ++generations });
    return new Response('{}');
  }) as typeof fetch;
  return fetcher;
}

function fakeStorage() {
  return gcsNewestRecords(
    'heisreal-test-worker-certificates',
    async () => 'token',
    storageApi(),
  );
}

const MACHINE = 'cw-3c970e1f22a4';
const OTHER = 'cw-000000000001';

let app: NestExpressApplication;
let url: string;
let ours: Awaited<ReturnType<typeof authority>>;
let records: NewestRecords;
let machineKey: ReturnType<typeof p256>;
let otherKey: ReturnType<typeof p256>;
let logged: Record<string, unknown>[];
let rawLines: string[];

/**
 * The enrol service as it runs: its real AppModule (rate limits and the error format) and its
 * wide events. Only what reaches outside is swapped: a local key for the KMS key, the records
 * bucket in memory, no Secret Manager. Rate limits are off, as everywhere off Cloud Run, unless
 * `rateLimits` turns them on with the test's clock.
 */
async function start(
  signer: Signer = ours.signer,
  { rateLimits }: { rateLimits?: { now: () => number } } = {},
) {
  const config: EnrolConfig = {
    ca: ours.ca,
    machines: new Map([
      [MACHINE, publicKeyLine(machineKey.publicKey)],
      [OTHER, publicKeyLine(otherKey.publicKey)],
    ]),
    lifetimeHours: 24,
    renewEveryHours: 6,
    environment: 'dev',
    kmsKeyVersion: 'unused',
    recordsBucket: 'unused',
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENROL_CONFIG)
    .useValue(config)
    .overrideProvider(SIGNER)
    .useValue(signer)
    .overrideProvider(NEWEST)
    .useValue(records)
    .overrideProvider(SECRET_MANAGER_CLIENT)
    .useValue({})
    .overrideProvider(SECRETS_PROJECT)
    .useValue('test-project')
    .overrideProvider(RATE_LIMITS_ACTIVE)
    .useValue(!!rateLimits)
    .overrideProvider(RATE_LIMIT_CLOCK)
    .useValue(rateLimits?.now ?? Date.now)
    .compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({
    ...APP_OPTIONS,
    logger: false,
  });
  configure(app);
  await app.listen(0, '127.0.0.1');
  url = `${await app.getUrl()}/v1/enrolments`;
}

async function post(body: unknown, from?: string) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // The caller's address as Google's front end adds it (Express trusts that one hop).
      ...(from ? { 'X-Forwarded-For': from } : {}),
    },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: (await res.json()) as Record<string, unknown>,
  };
}

/** The request's wide event, once the response has closed. */
async function requestEvent(): Promise<Record<string, unknown>> {
  return vi.waitFor(() => {
    const found = logged.find((e) => e['event'] === 'request');
    if (!found) throw new Error('not yet');
    return found;
  });
}

beforeEach(async () => {
  ours = await authority();
  records = fakeStorage();
  machineKey = p256();
  otherKey = p256();
  logged = [];
  rawLines = [];
  const capture = (line: unknown) => {
    rawLines.push(String(line));
    try {
      logged.push(JSON.parse(String(line)) as Record<string, unknown>);
    } catch {
      // not ours
    }
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  await start();
});

afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
});

describe('POST /v1/enrolments', () => {
  it('gives a listed machine with its own key a 24-hour certificate for that key, its environment and how often to renew (CWA-4, CWA-8b, CWA-24, WES-2)', async () => {
    const res = await post(
      enrolmentRequest('dev', MACHINE, machineKey.privateKey),
    );
    expect(res.status).toBe(201);
    expect(res.body['environment']).toBe('dev');
    expect(res.body['renewEveryHours']).toBe(6);
    const cert = new X509Certificate(String(res.body['certificate']));
    expect(cert.verify(ours.ca.publicKey)).toBe(true);
    expect(cert.subject).toContain(`CN=${MACHINE}`);
    expect(keySha256(cert.publicKey)).toBe(keySha256(machineKey.publicKey));
    const hours = (cert.validToDate.getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect(isNewest(cert, await records.read(MACHINE))).toBe(true);
    const event = await requestEvent();
    expect(event).toMatchObject({
      step: 'enrolment_issued',
      machine: MACHINE,
      key_sha256: keySha256(machineKey.publicKey),
    });
  });

  it("makes the new certificate the machine's newest, so an older line of renewals is refused (WES-2)", async () => {
    const older = await issueWorkerCertificate(
      {
        machine: MACHINE,
        publicKey: p256().publicKey,
        ca: ours.ca,
        lifetimeHours: 24,
        now: new Date(),
      },
      ours.signer,
    );
    const olderCert = new X509Certificate(older.certificate);
    await records.write(MACHINE, newestOf(olderCert));
    const res = await post(
      enrolmentRequest('dev', MACHINE, machineKey.privateKey),
    );
    expect(res.status).toBe(201);
    expect(isNewest(olderCert, await records.read(MACHINE))).toBe(false);
  });

  describe('refuses with 403 enrolment_refused and logs only the name and key fingerprint (WES-2, CWA-23)', () => {
    const cases: [string, () => unknown, string][] = [
      [
        'a name not in the OpenTofu list',
        () => enrolmentRequest('dev', 'cw-aaaaaaaaaaaa', machineKey.privateKey),
        'name_not_listed',
      ],
      [
        'a listed name with a different key',
        () => enrolmentRequest('dev', MACHINE, p256().privateKey),
        'key_not_listed',
      ],
      [
        'a proof not made by the key',
        () => ({
          ...enrolmentRequest('dev', MACHINE, machineKey.privateKey),
          proof: enrolmentRequest('dev', OTHER, machineKey.privateKey).proof,
        }),
        'bad_proof',
      ],
      [
        'a proof made for another environment',
        () => enrolmentRequest('prod', MACHINE, machineKey.privateKey),
        'bad_proof',
      ],
      [
        'a time more than a minute ahead',
        () =>
          enrolmentRequest(
            'dev',
            MACHINE,
            machineKey.privateKey,
            new Date(Date.now() + 2 * 60_000),
          ),
        'clock_skew',
      ],
      [
        'a time more than five minutes off',
        () =>
          enrolmentRequest(
            'dev',
            MACHINE,
            machineKey.privateKey,
            new Date(Date.now() - 6 * 60_000),
          ),
        'clock_skew',
      ],
    ];
    it.each(cases)('%s', async (_, body, reason) => {
      const request = body() as {
        machine: string;
        publicKey: string;
        proof: string;
      };
      const res = await post(request);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        code: 'enrolment_refused',
      });
      expect(await records.read(request.machine)).toBeNull();
      const event = await requestEvent();
      expect(event).toMatchObject({
        step: 'enrolment_refused',
        reason,
        machine: request.machine,
        outcome: 'refused',
      });
      expect(event['key_sha256']).toMatch(/^[0-9a-f]{64}$/);
      // Nothing else the caller sent: neither the key nor the proof.
      const keyBody = request.publicKey.split('\n')[1] ?? '';
      for (const line of rawLines) {
        expect(line).not.toContain(keyBody);
        expect(line).not.toContain(request.proof);
      }
    });
  });

  describe('answers 400 bad_request to a malformed request (WES-2)', () => {
    const good = () => enrolmentRequest('dev', MACHINE, machineKey.privateKey);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const cases: [string, () => unknown][] = [
      ['a missing field', () => ({ ...good(), proof: undefined })],
      ['an extra field', () => ({ ...good(), environment: 'prod' })],
      [
        'a name that is not a machine name',
        () => ({ ...good(), machine: 'Not A Name' }),
      ],
      [
        'a time that is not RFC 3339',
        () => ({ ...good(), signedAt: 'yesterday' }),
      ],
      [
        'a key that is not EC P-256',
        () => ({
          ...good(),
          publicKey: rsa.publicKey.export({ type: 'spki', format: 'pem' }),
        }),
      ],
      ['a key that is not a key', () => ({ ...good(), publicKey: 'hello' })],
      [
        'a proof that is not base64',
        () => ({ ...good(), proof: 'not base64!' }),
      ],
      ['not an object', () => [good()]],
    ];
    it.each(cases)('%s', async (_, body) => {
      const res = await post(body());
      expect(res.status).toBe(400);
      expect(res.body['code']).toBe('bad_request');
      expect(await records.read(MACHINE)).toBeNull();
    });
  });

  it('accepts each proof once: the same request sent again is refused and changes nothing (WES-2)', async () => {
    const request = enrolmentRequest('dev', MACHINE, machineKey.privateKey);
    expect((await post(request)).status).toBe(201);
    const first = await records.read(MACHINE);
    logged.length = 0;
    const again = await post(request);
    expect(again.status).toBe(403);
    expect(again.body['code']).toBe('enrolment_refused');
    expect((await requestEvent())['reason']).toBe('replayed');
    expect((await records.read(MACHINE))?.serial).toBe(first?.serial);
  });

  it('refuses a proof signed before the last accepted one, and accepts a later one (WES-2)', async () => {
    const earlier = enrolmentRequest(
      'dev',
      MACHINE,
      machineKey.privateKey,
      new Date(Date.now() - 60_000),
    );
    expect(
      (await post(enrolmentRequest('dev', MACHINE, machineKey.privateKey)))
        .status,
    ).toBe(201);
    expect((await post(earlier)).status).toBe(403);
    const later = enrolmentRequest(
      'dev',
      MACHINE,
      machineKey.privateKey,
      new Date(Date.now() + 1000),
    );
    expect((await post(later)).status).toBe(201);
    expect((await records.read(MACHINE))?.enrolledAt).toBe(later.signedAt);
  });

  it('hands out nothing when the authority key cannot sign: 503 and no record', async () => {
    await app.close();
    await start(async () => {
      throw new Error('KMS is down');
    });
    const res = await post(
      enrolmentRequest('dev', MACHINE, machineKey.privateKey),
    );
    expect(res.status).toBe(503);
    expect(res.body['code']).toBeUndefined();
    expect(await records.read(MACHINE)).toBeNull();
  });

  it('times its outside calls in the wide event: the records bucket as external.gcs, Cloud KMS as external.kms (writing-logs)', async () => {
    // Google's two APIs as the service calls them: the bucket in memory, KMS answering 500.
    const storage = storageApi();
    const google = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) =>
      String(input).startsWith('https://cloudkms.googleapis.com/')
        ? new Response('{}', { status: 500 })
        : storage(input, init)) as typeof fetch;
    const calls = outsideCalls(
      {
        kmsKeyVersion:
          'projects/heisreal-test/locations/europe-west2/keyRings/workers/cryptoKeys/ca/cryptoKeyVersions/1',
        recordsBucket: 'heisreal-test-worker-certificates',
      },
      async () => 'token',
      google,
    );
    records = calls.newest;
    await app.close();
    await start(calls.signer);
    const res = await post(
      enrolmentRequest('dev', MACHINE, machineKey.privateKey),
    );
    expect(res.status).toBe(503);
    const event = await requestEvent();
    expect(event['external']).toMatchObject({
      gcs: { calls: 1, status: 404 },
      kms: { calls: 1, status: 500 },
    });
  });
});

describe('POST /v1/enrolments rate limit', () => {
  const MINUTE = 60_000;
  // REQ-LIM-030's number, as the rule states it (never read from the code's own table).
  const PER_ADDRESS = 10;
  /** Our generic server error, the only thing a limited caller sees (REQ-LIM-019). */
  const GENERIC = {
    type: 'about:blank',
    title: 'Internal server error',
    status: 500,
  };
  let clock: number;

  beforeEach(async () => {
    await app.close();
    // The start of a minute, so the test knows where each window begins.
    clock = Date.UTC(2026, 11, 7, 12);
    await start(ours.signer, { rateLimits: { now: () => clock } });
  });

  /** `times` malformed requests from `ip`, each answered 400 (they count all the same). */
  async function tries(ip: string, times: number) {
    for (let i = 0; i < times; i++) {
      expect((await post({}, ip)).status).toBe(400);
    }
  }

  const limitedEvents = () =>
    logged.filter(
      (e) => e['event'] === 'request' && e['outcome'] === 'rate_limited',
    );

  /** Waits for a request from another address to be logged: everything sent before it is. */
  async function settled() {
    await post({}, '198.51.100.99');
    await vi.waitFor(() => {
      const marker = logged.find(
        (e) =>
          e['event'] === 'request' &&
          (e['client'] as { ip?: string } | undefined)?.ip === '198.51.100.99',
      );
      if (!marker) throw new Error('not yet');
    });
  }

  it('lets an address try 10 times a minute, then gives it only the generic error until the window slides on (REQ-LIM-030, REQ-LIM-019)', async () => {
    const ip = '203.0.113.10';
    await tries(ip, PER_ADDRESS);
    const limited = await post(
      enrolmentRequest('dev', MACHINE, machineKey.privateKey),
      ip,
    );
    expect(limited.status).toBe(500);
    expect(limited.headers.get('content-type')).toMatch(
      /^application\/problem\+json/,
    );
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(limited.headers.get('retry-after')).toBeNull();
    expect(limited.body).toEqual(GENERIC);
    // Nothing was signed or recorded.
    expect(await records.read(MACHINE)).toBeNull();

    // Another address enrols as usual.
    expect(
      (
        await post(
          enrolmentRequest('dev', MACHINE, machineKey.privateKey),
          '203.0.113.11',
        )
      ).status,
    ).toBe(201);

    clock += 2 * MINUTE;
    expect(
      (await post(enrolmentRequest('dev', OTHER, otherKey.privateKey), ip))
        .status,
    ).toBe(201);
  });

  it("logs only an address's first refusal in each minute, naming the group and never the address (REQ-LIM-031, REQ-LIM-021)", async () => {
    const ip = '203.0.113.20';
    await tries(ip, PER_ADDRESS);
    for (let i = 0; i < 5; i++) expect((await post({}, ip)).status).toBe(500);
    await settled();
    expect(limitedEvents()).toHaveLength(1);
    const [line] = limitedEvents();
    expect(line?.['rate_limit']).toEqual({
      group: 'enrolments',
      decision: 'refused',
    });
    expect(JSON.stringify(line)).not.toContain(ip);

    // A minute on, the address is still over (its earlier tries still count, weighted): its
    // first refusal in this minute is logged, the rest are not.
    clock += MINUTE + 1000;
    for (let i = 0; i < 3; i++) expect((await post({}, ip)).status).toBe(500);
    await settled();
    expect(limitedEvents()).toHaveLength(2);
    for (const event of limitedEvents()) {
      expect(JSON.stringify(event)).not.toContain(ip);
    }
  });

  it('refuses an address over its limit before reading the body: broken and oversized bodies get the generic error and write no line (REQ-LIM-030, REQ-LIM-031, REQ-LIM-019)', async () => {
    const send = (body: string, ip: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body,
      });
    // Under the limit the body is still read: broken JSON is a 400.
    expect((await send('{', '203.0.113.31')).status).toBe(400);

    const ip = '203.0.113.30';
    await tries(ip, PER_ADDRESS);
    // The first refusal is the one line this minute.
    expect((await post({}, ip)).status).toBe(500);
    await settled();
    const before = logged.length;
    const rawBefore = rawLines.length;
    for (const body of ['{', 'x'.repeat(2_000_000)]) {
      for (let i = 0; i < 3; i++) {
        const res = await send(body, ip);
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual(GENERIC);
      }
    }
    await settled();
    // Only the marker request's own line since.
    expect(logged.slice(before)).toHaveLength(1);
    for (const line of rawLines.slice(rawBefore)) {
      expect(line).not.toContain(ip);
    }
  });
});
