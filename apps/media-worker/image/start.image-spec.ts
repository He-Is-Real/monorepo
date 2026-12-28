import { execFile } from 'node:child_process';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { credentialConfig } from '@heisreal/worker-identity/client';

/**
 * The worker image starts with the rights of the worker's own Google account and no others: the
 * real entry point, worker and Dapr sidecar, signing in with a certificate as on a worker machine
 * (infra/worker-os), against a stand-in for Google that refuses everything the account may not do
 * (fake-google.mjs). Run against a built image, as render.image-spec.ts is. Needs Podman and
 * openssl; the container has no network.
 */
const run = promisify(execFile);
const image = process.env['MEDIA_WORKER_IMAGE'] ?? '';
const identityDir = '/w/identity';
const account = 'media-worker@heisreal-test.iam.gserviceaccount.com';
const hosts = [
  'sts.mtls.googleapis.com',
  'iamcredentials.mtls.googleapis.com',
  'cloudresourcemanager.googleapis.com',
  'secretmanager.googleapis.com',
  'logging.googleapis.com',
  'pubsub.googleapis.com',
  'pubsub.mtls.googleapis.com',
  'test.axiom.co',
];

describe.skipIf(!image)('the worker image at start-up', () => {
  let dir: string;
  let container: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'media-worker-start-'));
    await mkdir(join(dir, 'identity', 'keys'), { recursive: true });
    await copyFile(
      join(__dirname, 'fake-google.mjs'),
      join(dir, 'fake-google.mjs'),
    );
    const certificate = (name: string, extra: string[] = []) =>
      run('openssl', [
        ...['req', '-x509', '-newkey', 'ec', '-nodes', '-days', '1'],
        ...['-pkeyopt', 'ec_paramgen_curve:P-256', '-subj', `/CN=${name}`],
        ...['-keyout', join(dir, `${name}.key`)],
        ...['-out', join(dir, `${name}.pem`), ...extra],
      ]);
    await certificate('server', [
      '-addext',
      `subjectAltName=${hosts.map((host) => `DNS:${host}`).join(',')}`,
    ]);
    await certificate('machine');
    const info = {
      machine: 'machine',
      project: 'heisreal-test',
      projectNumber: '123456789012',
      pool: 'pool',
      provider: 'provider',
      serviceAccount: account,
      signerUrl: 'https://signer.invalid',
    };
    const pair = `${identityDir}/keys/current.pem`;
    const config = `${identityDir}/certificate_config.json`;
    const write = (name: string, content: unknown) =>
      writeFile(
        join(dir, 'identity', name),
        typeof content === 'string' ? content : JSON.stringify(content),
      );
    await write('identity.json', info);
    await write('credentials.json', credentialConfig(info, config));
    await write('certificate_config.json', {
      cert_configs: { workload: { cert_path: pair, key_path: pair } },
    });
    await write(
      'keys/current.pem',
      (await readFile(join(dir, 'machine.pem'), 'utf8')) +
        (await readFile(join(dir, 'machine.key'), 'utf8')),
    );
    await writeFile(join(dir, 'requests.jsonl'), '');
    // The image runs as nobody.
    await run('chmod', ['-R', 'a+rwX', dir]);
    await chmod(dir, 0o777);
  });

  afterEach(async () => {
    if (container) await run('podman', ['rm', '-f', '-t', '2', container]);
    container = undefined;
    // What the container wrote belongs to its own user.
    await run('podman', ['unshare', 'rm', '-rf', dir]);
    await rm(dir, { recursive: true, force: true });
  });

  /** Starts the image's own entry point beside the stand-in, as the machine's unit starts it. */
  async function start(env: Record<string, string> = {}) {
    const settings = {
      GCP_PROJECT: 'heisreal-test',
      MEDIA_WORKER_ACCOUNT: account,
      RESULT_WRITER_URL: 'https://writer.invalid',
      BUNNY_STREAM_LIBRARY_ID: '1',
      BUNNY_STREAM_READONLY_KEY_SECRET: 'bunny-stream-readonly-key',
      AXIOM_DATASET: 'test',
      AXIOM_TRACES_DATASET: 'test-traces',
      AXIOM_DOMAIN: 'test.axiom.co',
      AXIOM_TOKEN_SECRET: 'axiom-ingest-token',
      TRANSCRIBE_ENABLED: 'true',
      WORKER_IDENTITY_DIR: identityDir,
      IDENTITY_RENEWAL: 'agent',
      MEDIA_WORKER_WORK_DIR: '/tmp/work',
      XDG_STATE_HOME: '/tmp/state',
      // Dapr looks for the machine's address, and this container has no network.
      DAPR_HOST_IP: '127.0.0.1',
      // The stand-in's certificate, for Node and for Dapr (Go).
      NODE_EXTRA_CA_CERTS: '/w/server.pem',
      SSL_CERT_FILE: '/w/server.pem',
      ...env,
    };
    const { stdout } = await run('podman', [
      ...['run', '-d', '--pull=never', '--network=none', '--read-only'],
      ...['--cap-drop=all', '--security-opt=no-new-privileges'],
      ...['--sysctl', 'net.ipv4.ip_unprivileged_port_start=0'],
      ...['--tmpfs', '/tmp', '-v', `${dir}:/w:Z`],
      ...hosts.flatMap((host) => ['--add-host', `${host}:127.0.0.1`]),
      ...Object.entries(settings).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      ...['--entrypoint', 'bash', image, '-c'],
      'node /w/fake-google.mjs & until [ -e /w/ready ]; do sleep 0.1; done; exec media-worker run',
    ]);
    container = stdout.trim();
  }

  const output = async () => {
    const { stdout, stderr } = await run('podman', ['logs', container ?? ''], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout + stderr;
  };
  const running = async () =>
    (
      await run('podman', [
        ...['inspect', '-f', '{{.State.Running}}', container ?? ''],
      ])
    ).stdout.trim() === 'true';
  const requests = async () =>
    (await readFile(join(dir, 'requests.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { address: string; refused: boolean });
  /** The worker's own lines outside a job (main.ts `log`), by step. */
  const steps = (out: string) =>
    out
      .split('\n')
      .filter((line) => line.startsWith('{"severity"'))
      .map((line) => (JSON.parse(line) as { step?: string }).step);

  it('starts, reads its secrets and waits for jobs, asking Google for nothing the worker’s account may not do (CWA-31)', async () => {
    await start();
    const pulls = async () =>
      (await requests()).filter((r) => r.address.endsWith('/StreamingPull'));
    // Dapr pulls only once the worker has started and answered it.
    while ((await running()) && !(await pulls()).length) await pause();
    expect(
      (await requests()).filter((r) => r.refused).map((r) => r.address),
    ).toEqual([]);
    expect(steps(await output())).toContain('started');
    expect(await pulls()).not.toEqual([]);
    expect(await running()).toBe(true);
  });

  it('says in one line of its own why it stopped when Google’s library fails', async () => {
    await start({ FAKE_GOOGLE_REMOVES_CREDENTIALS: 'true' });
    while (await running()) await pause();
    const out = await output();
    expect(steps(out).filter((step) => step === 'stopped')).toHaveLength(1);
    // Nor Node's own report beside it.
    expect(out).not.toContain('Node.js v');
  });
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
