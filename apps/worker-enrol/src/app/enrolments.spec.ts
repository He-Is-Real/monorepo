import {
  generateKeyPairSync,
  type KeyObject,
  sign,
  X509Certificate,
} from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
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
import { configure } from './configure';
import {
  ENROL_CONFIG,
  type EnrolConfig,
  NEWEST,
  outsideCalls,
  SIGNER,
} from './config';
import { EnrolmentsController } from './enrolments.controller';
import { ProblemFilter } from './problem.filter';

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

let app: INestApplication;
let url: string;
let ours: Awaited<ReturnType<typeof authority>>;
let records: NewestRecords;
let machineKey: ReturnType<typeof p256>;
let logged: Record<string, unknown>[];
let rawLines: string[];

/** The enrol service as it runs (its wide events included), with a local key for the KMS key. */
async function start(signer: Signer = ours.signer) {
  const config: EnrolConfig = {
    ca: ours.ca,
    machines: new Map([
      [MACHINE, publicKeyLine(machineKey.publicKey)],
      ['cw-000000000001', publicKeyLine(p256().publicKey)],
    ]),
    lifetimeHours: 24,
    renewEveryHours: 6,
    environment: 'dev',
    kmsKeyVersion: 'unused',
    recordsBucket: 'unused',
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [EnrolmentsController],
    providers: [
      { provide: APP_FILTER, useClass: ProblemFilter },
      { provide: ENROL_CONFIG, useValue: config },
      { provide: SIGNER, useValue: signer },
      { provide: NEWEST, useValue: records },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  configure(app);
  await app.listen(0, '127.0.0.1');
  url = `${await app.getUrl()}/v1/enrolments`;
}

async function post(body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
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
          proof: enrolmentRequest(
            'dev',
            'cw-000000000001',
            machineKey.privateKey,
          ).proof,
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
