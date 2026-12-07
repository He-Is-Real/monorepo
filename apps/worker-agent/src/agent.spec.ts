import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  X509Certificate,
} from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkEnrolment,
  displayFingerprint,
  issueWorkerCertificate,
  keySha256,
  makeCaCertificate,
  openTofuLine,
  parseEnrolment,
  publicKeyLine,
  type Signer,
} from '@heisreal/worker-identity';
import { IdentityStore } from '@heisreal/worker-identity/client';
import { CHECK_EVERY_MS, ENROL_EVERY_MS, type Log, runAgent } from './agent';
import { machineKey } from './machine-key';
import type { AgentPaths } from './paths';

const p256 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const keySigner =
  (key: KeyObject): Signer =>
  async (data) =>
    sign('sha256', data, { key, dsaEncoding: 'der' });
const MAC = '3c:97:0e:1f:22:a4';
const MACHINE = 'cw-3c970e1f22a4';

let dir: string;
let paths: AgentPaths;
let ca: X509Certificate;
let caSigner: Signer;
let lines: Record<string, unknown>[];
const log: Log = (fields) => lines.push(fields);

/** A /sys/class/net with one wired card (and Wi-Fi beside it). */
async function fakeNet(root: string) {
  const card = async (
    name: string,
    files: Record<string, string>,
    dirs: string[],
  ) => {
    await mkdir(join(root, name), { recursive: true });
    for (const [file, content] of Object.entries(files))
      await writeFile(join(root, name, file), `${content}\n`);
    for (const d of dirs) await mkdir(join(root, name, d));
  };
  await card('end0', { type: '1', addr_assign_type: '0', address: MAC }, [
    'device',
  ]);
  await card(
    'wlan0',
    { type: '1', addr_assign_type: '0', address: 'dc:a6:32:00:00:01' },
    ['device', 'wireless'],
  );
  await card(
    'lo',
    { type: '772', addr_assign_type: '0', address: '00:00:00:00:00:00' },
    [],
  );
}

/**
 * worker-enrol in memory, with the real checks: admits `listed` (name → key) and answers like
 * the service (201, 403). `answered` counts the requests.
 */
function enrolService(listed: Map<string, string>, lifetimeHours = 24) {
  const state = { answered: 0 };
  const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
    state.answered += 1;
    const request = parseEnrolment(JSON.parse(String(init?.body)));
    if (!request) return new Response('{}', { status: 400 });
    try {
      checkEnrolment(request, listed, 'dev', new Date());
    } catch {
      return new Response('{"code":"enrolment_refused"}', { status: 403 });
    }
    const { certificate } = await issueWorkerCertificate(
      {
        machine: request.machine,
        publicKey: request.key,
        ca,
        lifetimeHours,
        now: new Date(),
      },
      caSigner,
    );
    return Response.json(
      { certificate, environment: 'dev', renewEveryHours: 6 },
      { status: 201 },
    );
  }) as typeof fetch;
  return { fetcher, state };
}

/** Runs the agent until `until` says stop; each wait is recorded and returns at once. */
async function run(
  fetcher: typeof fetch,
  until: (waits: number[]) => boolean,
  renewals = vi.fn(async () => () => undefined),
) {
  const stop = new AbortController();
  const waits: number[] = [];
  await runAgent({
    paths,
    log,
    fetcher,
    qr: async (text) => `QR(${text})\n`,
    renewals,
    signal: stop.signal,
    sleep: async (ms) => {
      waits.push(ms);
      if (until(waits)) stop.abort();
    },
  });
  return { waits, renewals };
}

const screen = () => readFile(join(paths.runtime, 'screen.txt'), 'utf8');
const qrFile = () => readFile(join(paths.runtime, 'qr.txt'), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'worker-agent-'));
  paths = {
    state: join(dir, 'state'),
    runtime: join(dir, 'run'),
    environments: join(dir, 'environments'),
    sysClassNet: join(dir, 'net'),
  };
  await Promise.all(
    [paths.runtime, paths.environments].map((d) =>
      mkdir(d, { recursive: true }),
    ),
  );
  await mkdir(paths.state, { recursive: true, mode: 0o700 });
  await fakeNet(paths.sysClassNet);
  const authority = p256();
  caSigner = keySigner(authority.privateKey);
  ca = new X509Certificate(
    await makeCaCertificate(
      {
        commonName: 'test authority',
        publicKey: authority.publicKey,
        notBefore: new Date('2026-01-01T00:00:00Z'),
        notAfter: new Date('2036-01-01T00:00:00Z'),
      },
      caSigner,
    ),
  );
  await writeFile(
    join(paths.environments, 'dev.json'),
    JSON.stringify({
      environment: 'dev',
      enrolUrl: 'https://worker-enrol.example',
      project: 'heisreal-test',
      projectNumber: '123',
      pool: 'workers',
      provider: 'worker-ca',
      serviceAccount: 'media-worker@heisreal-test.iam.gserviceaccount.com',
      signerUrl: 'https://cert-signer.example',
      caCertificate: ca.toString(),
    }),
  );
  lines = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the certificate agent on a worker machine', () => {
  it('names itself cw- and its wired card, makes one key it keeps, and shows both with the OpenTofu line (CWA-8h, CWA-23, CWA-8q)', async () => {
    const { fetcher } = enrolService(new Map());
    await run(fetcher, (waits) => waits.length >= 1);
    expect((await readFile(join(paths.state, 'name'), 'utf8')).trim()).toBe(
      MACHINE,
    );
    const keyFile = join(paths.state, 'machine-key.pem');
    expect((await stat(keyFile)).mode & 0o777).toBe(0o600);
    const key = createPublicKey(await machineKey(paths));
    const text = await screen();
    expect(text).toContain(`Worker machine ${MACHINE}`);
    expect(text).toContain(openTofuLine(MACHINE, key));
    expect(text).toContain(`Key ${displayFingerprint(keySha256(key))}`);
    expect(text).toContain('QR code: Ctrl and minus, then worker-identity qr');
    for (const line of text.split('\n')) {
      // Fits the Pi's 50 columns in the large text, except the OpenTofu line itself.
      if (!line.includes('public_key'))
        expect(line.length).toBeLessThanOrEqual(48);
    }
    // The QR code is not in the large text, where it cannot fit; `worker-identity qr` shows it
    // alone, with the name and key under it.
    expect(text).not.toContain('QR(');
    const line = openTofuLine(MACHINE, key);
    expect(await qrFile()).toBe(
      `QR(${line})\n${MACHINE}  Key ${displayFingerprint(keySha256(key))}\n`,
    );

    // A restart keeps the same name and key.
    await run(fetcher, (waits) => waits.length >= 1);
    expect(keySha256(createPublicKey(await machineKey(paths)))).toBe(
      keySha256(key),
    );
    expect((await readFile(join(paths.state, 'name'), 'utf8')).trim()).toBe(
      MACHINE,
    );
  });

  it('asks every 5 minutes until its line is added, then enrols, writes its environment and renews every 6 hours (CWA-4, CWA-8b, CWA-24)', async () => {
    const listed = new Map<string, string>();
    const { fetcher, state } = enrolService(listed);
    // The machine makes its key at first start; the owner reads its line off the screen.
    const line = publicKeyLine(createPublicKey(await machineKey(paths)));
    const { waits, renewals } = await run(fetcher, (w) => {
      // After the second refusal, the owner adds the line.
      if (w.length === 2) listed.set(MACHINE, line);
      return w.some((ms) => ms === CHECK_EVERY_MS);
    });
    expect(waits.slice(0, 2)).toEqual([ENROL_EVERY_MS, ENROL_EVERY_MS]);
    expect(state.answered).toBe(3);
    expect(lines.filter((l) => l['step'] === 'enrolment_waiting')).toHaveLength(
      2,
    );
    expect(lines.find((l) => l['step'] === 'enrolled')).toMatchObject({
      machine: MACHINE,
      environment: 'dev',
    });
    expect(
      (await readFile(join(paths.state, 'environment'), 'utf8')).trim(),
    ).toBe('dev');
    const store = new IdentityStore(paths.state);
    const cert = new X509Certificate((await store.current()).certificate);
    expect(cert.subject).toContain(`CN=${MACHINE}`);
    expect((await store.info()).signerUrl).toBe('https://cert-signer.example');
    expect(renewals).toHaveBeenCalledWith(
      expect.any(IdentityStore),
      6 * 3600_000,
      log,
    );
    expect(await screen()).toContain('Enrolled in dev.');
    // No line holds a key or certificate.
    expect(JSON.stringify(lines)).not.toMatch(/BEGIN|MFkw/);
  });

  it('enrols again by itself once its certificate has expired (CWA-8b)', async () => {
    const listed = new Map<string, string>();
    const key = await machineKey(paths);
    listed.set(MACHINE, publicKeyLine(createPublicKey(key)));
    // Enrolled once, with a certificate that runs out at once (a long power cut).
    const first = enrolService(listed, 1);
    let checks = 0;
    const { renewals } = await run(first.fetcher, (w) => {
      if (w.at(-1) === CHECK_EVERY_MS) checks += 1;
      return checks >= 2;
    });
    expect(first.state.answered).toBe(1);
    // The same agent, later: the certificate has expired; the agent enrols again.
    const later = enrolService(listed);
    const stop = new AbortController();
    await runAgent({
      paths,
      log,
      fetcher: later.fetcher,
      qr: async () => '',
      renewals,
      signal: stop.signal,
      now: () => Date.now() + 2 * 3600_000,
      sleep: async () => {
        if (later.state.answered >= 1) stop.abort();
      },
    });
    expect(lines.some((l) => l['step'] === 'certificate_expired')).toBe(true);
    expect(later.state.answered).toBe(1);
  });

  it('says on screen and in its log when the enrol service cannot be reached, and keeps trying', async () => {
    const fetcher = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    const { waits } = await run(fetcher, (w) => w.length >= 3);
    expect(waits).toEqual([ENROL_EVERY_MS, ENROL_EVERY_MS, ENROL_EVERY_MS]);
    const failed = lines.filter((l) => l['step'] === 'enrolment_failed');
    expect(failed).toHaveLength(3);
    expect(failed[2]).toMatchObject({ event: 'retry_limit' });
    expect(await screen()).toContain('Cannot reach the enrol service.');
  });
});
