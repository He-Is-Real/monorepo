import {
  generateKeyPairSync,
  type KeyObject,
  sign,
  X509Certificate,
} from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  issueWorkerCertificate,
  makeCaCertificate,
  type Signer,
} from '@heisreal/worker-identity';
import {
  credentialConfig,
  type IdentityInfo,
  IdentityStore,
} from '@heisreal/worker-identity/client';
import { workerIdentity } from '.';

/**
 * The worker's start-up with its machine identity (Joel, 2026-11-08): what `enrol` left on disk,
 * written by the real store with a real certificate from a test authority, read back the way the
 * worker starts. Settings that would make renewal never run, or send the certificate request
 * anywhere but https, stop the start-up before renewal begins.
 */
describe('the worker’s identity at start-up', () => {
  const p256 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keySigner =
    (key: KeyObject): Signer =>
    async (data) =>
      sign('sha256', data, { key, dsaEncoding: 'der' });
  const info: IdentityInfo = {
    machine: 'joel-pc',
    project: 'p',
    projectNumber: '1',
    pool: 'workers',
    provider: 'worker-ca',
    serviceAccount: 'media-worker@p.iam.gserviceaccount.com',
    signerUrl: 'https://cert-signer.example',
  };
  let dir: string;
  let lines: Record<string, unknown>[];
  const stops: (() => void)[] = [];

  /** What enrol leaves: identity.json, ca.pem, credentials.json and a current certificate. */
  async function enrolled(overrides: Partial<IdentityInfo> = {}) {
    const store = new IdentityStore(join(dir, 'identity'));
    const authority = p256();
    const caSigner = keySigner(authority.privateKey);
    const ca = new X509Certificate(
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
    await store.prepare();
    const written = { ...info, ...overrides };
    await store.writeInfo(
      written,
      ca.toString(),
      credentialConfig(written, store.certificateConfigPath),
    );
    const key = p256();
    const { certificate } = await issueWorkerCertificate(
      {
        machine: 'joel-pc',
        publicKey: key.publicKey,
        ca,
        lifetimeHours: 24,
        now: new Date(),
      },
      caSigner,
    );
    await store.install(
      key.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      certificate,
    );
    return { WORKER_IDENTITY_DIR: store.dir };
  }

  const start = async (env: NodeJS.ProcessEnv) => {
    const identity = await workerIdentity((l) => lines.push(l), env);
    stops.push(identity.stop);
    return identity;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'worker-identity-start-'));
    lines = [];
  });
  afterEach(async () => {
    for (const stop of stops.splice(0)) stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('starts as the service account enrol recorded, with its credentials, and stops', async () => {
    const identity = await start(await enrolled());
    expect(identity.serviceAccount).toBe(info.serviceAccount);
    expect(typeof identity.idToken).toBe('function');
    expect(typeof identity.google.request).toBe('function');
    identity.stop();
    expect(lines).toEqual([]);
  });

  it.each(['1', '0.5', '596'])(
    'takes a renewal every %s hours',
    async (hours) => {
      await expect(
        start({ ...(await enrolled()), IDENTITY_RENEW_HOURS: hours }),
      ).resolves.toMatchObject({ serviceAccount: info.serviceAccount });
    },
  );

  it.each(['0', '-6', 'six', '597', 'Infinity'])(
    'refuses a renewal every %s hours, which a timer can’t hold or would never fire',
    async (hours) => {
      await expect(
        start({ ...(await enrolled()), IDENTITY_RENEW_HOURS: hours }),
      ).rejects.toThrow(
        'IDENTITY_RENEW_HOURS must be more than 0 and at most 596',
      );
    },
  );

  it('refuses a signing service that isn’t https: the renewal’s ID token would go in the clear', async () => {
    for (const signerUrl of ['http://cert-signer.example', 'cert-signer']) {
      await expect(start(await enrolled({ signerUrl }))).rejects.toThrow(
        "the signing service's address (signerUrl in identity.json) must be https",
      );
    }
  });

  it('refuses to start on a machine that was never enrolled', async () => {
    await expect(
      start({ WORKER_IDENTITY_DIR: join(dir, 'nothing-here') }),
    ).rejects.toThrow(/ENOENT/);
  });

  it('only reads the certificate when the machine’s agent renews it, so the two never refuse each other', async () => {
    const env = {
      ...(await enrolled({ signerUrl: 'http://not-used.example' })),
      IDENTITY_RENEWAL: 'agent',
      IDENTITY_RENEW_HOURS: '0',
    };
    const store = new IdentityStore(env.WORKER_IDENTITY_DIR);
    const before = await store.current();
    const identity = await start(env);
    expect(identity.serviceAccount).toBe(info.serviceAccount);
    identity.stop();
    expect(await store.current()).toEqual(before);
    expect(await store.pending()).toBeNull();
    expect(lines).toEqual([]);
  });

  it.each(['', 'none', 'Agent'])(
    'refuses IDENTITY_RENEWAL set to %j: a typo never leaves a certificate unrenewed',
    async (value) => {
      await expect(
        start({ ...(await enrolled()), IDENTITY_RENEWAL: value }),
      ).rejects.toThrow('IDENTITY_RENEWAL must be worker or agent');
    },
  );
});
