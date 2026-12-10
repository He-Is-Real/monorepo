import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { wideEvents } from '@heisreal/http/wide-events';
import { unlistedLogFields } from '@heisreal/logging';
import { OAuth2Client } from 'google-auth-library';
import {
  GCLOUD_AUDIENCE,
  googleVerifier,
  type IdTokenVerifier,
} from './caller';
import {
  AUTHORITY,
  SHELL_CONFIG,
  shellSignerConfig,
  SIGNER,
  VERIFIER,
} from './config';
import { ShellProblemFilter } from './problem.filter';
import { authorityLine, type DerSigner } from './ssh';
import { SshCertificatesController } from './ssh-certificates.controller';

// The real route, certificate code and OpenSSH; a local P-256 key stands in for the shell-ca KMS
// key (same algorithm), and Cloud Run's checked token is made by hand (its signature removed, as
// Cloud Run passes it on).
const p256 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const derSigner =
  (key: KeyObject): DerSigner =>
  async (data) =>
    sign('sha256', data, { key, dsaEncoding: 'der' });

const b64url = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString('base64url');
const token = (
  claims: Record<string, unknown>,
  signature = 'SIGNATURE_REMOVED_BY_GOOGLE',
) => `${b64url({ alg: 'RS256' })}.${b64url(claims)}.${signature}`;
const checkedBy = (email: string, verified = true) =>
  `Bearer ${token({ email, email_verified: verified, aud: 'gcloud' })}`;

const OWNER = 'owner@example.org';
/** The settings as OpenTofu writes them on the Cloud Run service (modules/gcp/shell_signer.tf). */
const settings = {
  KMS_KEY_VERSION:
    'projects/heisreal-dev/locations/europe-west2/keyRings/worker-identity/cryptoKeys/shell-ca/cryptoKeyVersions/1',
  SHELL_ENVIRONMENT: 'dev',
  ALLOWED_CALLERS: ' Owner@Example.org ,',
  // Cloud Run sets it itself.
  K_SERVICE: 'shell-signer',
};
const sshd = ['/usr/sbin/sshd', '/usr/bin/sshd'].find((p) => existsSync(p));

describe('POST /v1/ssh-certificates (a developer asks for a 10-minute shell certificate)', () => {
  let app: INestApplication;
  let url: string;
  let dir: string;
  const ca = p256();
  const other = p256();
  const logs: string[] = [];
  let signs = 0;
  let failSigning = false;
  let signWith: KeyObject | undefined;
  const verified: string[] = [];

  const config = { ...shellSignerConfig(settings) };
  const verifier: IdTokenVerifier = async (whole) => {
    verified.push(whole);
    if (whole.endsWith('.bad-signature')) throw new Error('invalid signature');
    return JSON.parse(
      Buffer.from(whole.split('.')[1] ?? '', 'base64url').toString(),
    ) as Record<string, unknown>;
  };

  const post = (body: unknown, headers: Record<string, string>) =>
    fetch(`${url}/v1/ssh-certificates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  /** A throwaway key as tools/scripts/worker-shell.sh makes it (ssh-keygen), in its own folder. */
  const throwaway = (name: string) => {
    const path = join(dir, name);
    execFileSync('ssh-keygen', [
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      '',
      '-f',
      path,
    ]);
    return { path, publicKey: readFileSync(`${path}.pub`, 'utf8').trim() };
  };

  /** Every line written so far, parsed. */
  const entries = () =>
    logs.map((line) => JSON.parse(line) as Record<string, unknown>);

  /** The last wide event written. */
  const lastEvent = () =>
    JSON.parse(logs.at(-1) ?? '{}') as {
      user?: { email?: string };
      ssh_certificate?: Record<string, unknown>;
      outcome?: string;
      error?: Record<string, unknown>;
    };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'shell-signer-'));
    const moduleRef = await Test.createTestingModule({
      controllers: [SshCertificatesController],
      providers: [
        { provide: APP_FILTER, useClass: ShellProblemFilter },
        { provide: SHELL_CONFIG, useValue: config },
        {
          provide: SIGNER,
          useValue: (async (data) => {
            signs++;
            if (failSigning) throw new Error('Cloud KMS answered 503');
            return derSigner(signWith ?? ca.privateKey)(data);
          }) satisfies DerSigner,
        },
        { provide: AUTHORITY, useValue: async () => ca.publicKey },
        { provide: VERIFIER, useValue: verifier },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(wideEvents('shell-signer'));
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    // INFO and WARNING lines go to stdout, ERROR to stderr (libs/logging).
    for (const stream of ['log', 'error'] as const) {
      vi.spyOn(console, stream).mockImplementation((line: string) => {
        logs.push(line);
      });
    }
  });

  beforeEach(() => {
    signs = 0;
    failSigning = false;
    signWith = undefined;
    config.onCloudRun = true;
    verified.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Logs in with the certificate to a real sshd (inetd mode through ssh's ProxyCommand: no port)
   * that trusts `trusted` as its user authority, as the image's sshd trusts shell-ca, and accepts
   * the principal `developer` for the account running the test.
   */
  const loginWith = (key: string, certificate: string, trusted: KeyObject) => {
    if (!sshd)
      throw new Error('these tests need OpenSSH server (sshd) installed');
    writeFileSync(`${key}-cert.pub`, `${certificate}\n`);
    const host = join(dir, 'host');
    if (!existsSync(host)) {
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', host]);
    }
    writeFileSync(
      join(dir, 'ca.pub'),
      `${authorityLine(trusted, 'shell-ca')}\n`,
    );
    writeFileSync(join(dir, 'principals'), 'developer\n');
    writeFileSync(
      join(dir, 'sshd_config'),
      [
        `HostKey ${host}`,
        `TrustedUserCAKeys ${join(dir, 'ca.pub')}`,
        `AuthorizedPrincipalsFile ${join(dir, 'principals')}`,
        'AuthorizedKeysFile none',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'StrictModes no',
        'UsePAM no',
        'LogLevel VERBOSE',
        '',
      ].join('\n'),
    );
    const result = spawnSync(
      'ssh',
      [
        '-F',
        'none',
        '-o',
        `ProxyCommand=${sshd} -i -e -f ${join(dir, 'sshd_config')}`,
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        'UserKnownHostsFile=/dev/null',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        'BatchMode=yes',
        '-i',
        key,
        `${userInfo().username}@worker`,
        'echo shell-open',
      ],
      { encoding: 'utf8', timeout: 30_000 },
    );
    return { ok: result.stdout.trim() === 'shell-open', log: result.stderr };
  };

  it('gives a 10-minute certificate in the caller’s name that logs in as developer, and sshd logs the email and serial (WES-3, CWA-5, CWA-8l)', async () => {
    const key = throwaway('ok');
    const before = Date.now();
    const res = await post(
      { publicKey: key.publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      certificate: string;
      serial: number;
      validBefore: string;
    };
    expect(body.certificate).toMatch(/^ssh-ed25519-cert-v01@openssh\.com AAAA/);
    const lifetime = Date.parse(body.validBefore) - before;
    expect(lifetime).toBeGreaterThan(9 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(10 * 60_000 + 1000);

    const login = loginWith(key.path, body.certificate, ca.publicKey);
    expect(login.ok).toBe(true);
    expect(login.log).toContain(`ID ${OWNER} (serial ${body.serial})`);

    // OpenSSH's own reading of it: a user certificate for `developer`, a terminal and nothing else.
    const shown = execFileSync(
      'ssh-keygen',
      ['-L', '-f', `${key.path}-cert.pub`],
      {
        encoding: 'utf8',
      },
    );
    expect(shown).toContain(
      'Type: ssh-ed25519-cert-v01@openssh.com user certificate',
    );
    expect(shown).toMatch(/Principals:\s+developer\n/);
    expect(shown).toMatch(/Critical Options: \(none\)/);
    expect(shown).toMatch(/Extensions:\s+permit-pty\n/);

    // The signer's log line: who, which environment, the serial and the expiry; never the certificate.
    const event = lastEvent();
    expect(event['user']?.email).toBe(OWNER);
    expect(event['ssh_certificate']).toMatchObject({
      environment: 'dev',
      serial: String(body.serial),
      valid_before: body.validBefore,
    });
    expect(logs.at(-1)).not.toContain(body.certificate.split(' ')[1]);
    // Every field written is in libs/logging's list (writing-logs).
    expect(unlistedLogFields(entries())).toEqual([]);
  });

  it('is refused by a machine that trusts another environment’s shell-ca (CWA-5)', async () => {
    const key = throwaway('other-env');
    const res = await post(
      { publicKey: key.publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    const { certificate } = (await res.json()) as { certificate: string };
    expect(loginWith(key.path, certificate, other.publicKey).ok).toBe(false);
  });

  it('refuses a caller who is not on the list, or whose email Google has not verified, without signing (WES-3)', async () => {
    const key = throwaway('refused');
    for (const authorization of [
      checkedBy('someone@example.org'),
      checkedBy(OWNER, false),
      `Bearer ${token({ aud: 'gcloud' })}`,
      'Bearer not-a-token',
      '',
    ]) {
      const res = await post(
        { publicKey: key.publicKey },
        { Authorization: authorization },
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'shell_refused' });
    }
    expect(signs).toBe(0);
    expect(lastEvent()['outcome']).toBe('refused');
  });

  it('reads the token in every Bearer form Cloud Run may deliver it: the scheme in any case, any number of spaces (WES-3)', async () => {
    // The caller sends `Bearer <token>`. Google documents that Cloud Run removes the signature,
    // not how it writes the header around the token (dev, 2026-12-10: every certificate refused
    // while only `Bearer ` exactly was read).
    const key = throwaway('delivered');
    const stripped = token({ email: OWNER, email_verified: true });
    for (const [name, value] of [
      ['Authorization', `Bearer ${stripped}`],
      ['Authorization', `bearer ${stripped}`],
      ['Authorization', `BEARER  ${stripped}`],
      ['Authorization', `bEaReR    ${stripped}`],
      ['X-Serverless-Authorization', `bearer ${stripped}`],
    ] as const) {
      const res = await post({ publicKey: key.publicKey }, { [name]: value });
      expect(res.status).toBe(201);
    }
    expect(signs).toBe(5);
  });

  it('takes a token with no scheme only when its signature verifies, never one without its signature (WES-3)', async () => {
    const key = throwaway('bare');
    const signed = token(
      { email: OWNER, email_verified: true },
      'real-signature',
    );
    const good = await post(
      { publicKey: key.publicKey },
      { Authorization: signed },
    );
    expect(good.status).toBe(201);
    expect(verified).toEqual([signed]);
    const stripped = token({ email: OWNER, email_verified: true });
    for (const name of ['Authorization', 'X-Serverless-Authorization']) {
      const res = await post(
        { publicKey: key.publicKey },
        { [name]: stripped },
      );
      expect(res.status).toBe(403);
      expect(lastEvent().error?.['message']).toBe(
        'signature removed, but no Bearer scheme',
      );
    }
    expect(signs).toBe(1);
  });

  it('refuses a forged token without its signature or scheme in X-Serverless-Authorization, even beside a valid one in Authorization (WES-3)', async () => {
    // If Cloud Run checked only the Bearer form and passed anything else through, this would name
    // whoever the forger chose.
    const key = throwaway('forged');
    const res = await post(
      { publicKey: key.publicKey },
      {
        Authorization: `Bearer ${token({ email: OWNER, email_verified: true }, 'real-signature')}`,
        'X-Serverless-Authorization': token({
          email: OWNER,
          email_verified: true,
        }),
      },
    );
    expect(res.status).toBe(403);
    expect(lastEvent().error?.['message']).toBe(
      'signature removed, but no Bearer scheme',
    );
    expect(signs).toBe(0);
  });

  it('refuses a malformed X-Serverless-Authorization without falling back to Authorization (WES-3)', async () => {
    const key = throwaway('malformed-serverless');
    for (const serverless of ['', 'Basic abc', 'Bearer not-a-token']) {
      const res = await post(
        { publicKey: key.publicKey },
        {
          Authorization: checkedBy(OWNER),
          'X-Serverless-Authorization': serverless,
        },
      );
      expect(res.status).toBe(403);
      expect(lastEvent().error?.['message']).toBe(
        'X-Serverless-Authorization is malformed',
      );
    }
    expect(signs).toBe(0);
  });

  it('still refuses any other form: a tab, another separator, another scheme, more or fewer segments (WES-3)', async () => {
    const key = throwaway('malformed');
    const stripped = token({ email: OWNER, email_verified: true });
    const [h, p] = stripped.split('.');
    for (const value of [
      `bearer\t${stripped}`,
      `Bearer:${stripped}`,
      `Bearer,${stripped}`,
      `Basic ${stripped}`,
      `Token ${stripped}`,
      `Bearer ${h}.${p}`,
      `Bearer ${h}.${p}.`,
      `Bearer ${stripped}.extra`,
      `Bearer ${h}.${p}.SIGNATURE_REMOVED_BY_GOOGLE!`,
    ]) {
      const res = await post(
        { publicKey: key.publicKey },
        { Authorization: value },
      );
      expect(res.status).toBe(403);
    }
    expect(signs).toBe(0);
  });

  it('trusts a token without its signature, in any accepted form, only on Cloud Run (WES-3)', async () => {
    config.onCloudRun = false;
    const key = throwaway('off-run-forms');
    const stripped = token({ email: OWNER, email_verified: true });
    for (const value of [
      `bearer ${stripped}`,
      `BEARER  ${stripped}`,
      stripped,
    ]) {
      const res = await post(
        { publicKey: key.publicKey },
        { Authorization: value },
      );
      expect(res.status).toBe(403);
    }
    expect(verified).toHaveLength(0);
    expect(signs).toBe(0);
  });

  it('logs the identity header’s shape on a refusal, in fixed words and counts, never the token or email (WES-3)', async () => {
    const key = throwaway('shapes');
    const stripped = token({ email: OWNER, email_verified: false });
    const [h, p] = stripped.split('.');
    const cases: [Record<string, string>, string][] = [
      [{}, 'header=neither'],
      [
        { Authorization: `bearer  ${stripped}` },
        'header=authorization scheme=bearer spaces=2 tab=no segments=3 signature_removed=yes length=1-499',
      ],
      [
        { 'X-Serverless-Authorization': stripped, Authorization: 'x' },
        'header=both scheme=none spaces=0 tab=no segments=3 signature_removed=yes length=1-499',
      ],
      [
        { Authorization: `Basic\t${h}.${p}` },
        'header=authorization scheme=basic spaces=0 tab=yes segments=2 signature_removed=no length=1-499',
      ],
      [
        { Authorization: `Weird ${'a.'.repeat(600)}a` },
        'header=authorization scheme=other spaces=1 tab=no segments=9+ signature_removed=no length=1000-1999',
      ],
    ];
    for (const [headers, shape] of cases) {
      await post({ publicKey: key.publicKey }, headers);
      const event = lastEvent();
      expect(event.outcome).toBe('refused');
      expect(event.ssh_certificate?.['identity_header']).toBe(shape);
      const line = logs.at(-1) ?? '';
      expect(line).not.toContain(p);
      expect(line).not.toContain(OWNER);
    }
    expect(unlistedLogFields(entries())).toEqual([]);
    // A certificate's event has no shape: it is written only when refusing.
    await post(
      { publicKey: key.publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(lastEvent().ssh_certificate?.['identity_header']).toBeUndefined();
  });

  it('logs why it refused a caller, in its own words, never what they sent (WES-3)', async () => {
    const key = throwaway('reasons');
    const cases: [Record<string, string>, string][] = [
      [{}, 'no identity token'],
      [{ Authorization: 'Basic abc' }, 'identity token is not a JWT'],
      [{ Authorization: checkedBy(OWNER, false) }, 'no verified Google email'],
      [
        { Authorization: checkedBy('someone@example.org') },
        'not an allowed caller',
      ],
    ];
    for (const [headers, message] of cases) {
      await post({ publicKey: key.publicKey }, headers);
      expect(lastEvent().error).toMatchObject({
        code: 'shell_refused',
        message,
      });
    }
    config.onCloudRun = false;
    await post(
      { publicKey: key.publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(lastEvent().error?.['message']).toBe(
      'signature removed, but not running on Cloud Run',
    );
    config.onCloudRun = true;
    await post(
      { publicKey: key.publicKey },
      {
        Authorization: `Bearer ${token({ email: OWNER, email_verified: true }, 'bad-signature')}`,
      },
    );
    expect(lastEvent().error?.['message']).toBe(
      'identity token does not verify',
    );
  });

  it('reads who called from the header Cloud Run checked, not from a second one the caller added (WES-3)', async () => {
    const key = throwaway('serverless');
    const res = await post(
      { publicKey: key.publicKey },
      {
        'X-Serverless-Authorization': checkedBy('someone@example.org'),
        Authorization: checkedBy(OWNER),
      },
    );
    expect(res.status).toBe(403);
    expect(signs).toBe(0);
  });

  it('does not trust a token whose signature was removed when it is not running on Cloud Run (WES-3)', async () => {
    config.onCloudRun = false;
    const res = await post(
      { publicKey: throwaway('off-cloud-run').publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(res.status).toBe(403);
    expect(signs).toBe(0);
  });

  it('verifies a token that still carries its signature (one Cloud Run did not check) (WES-3)', async () => {
    const key = throwaway('signed');
    const good = await post(
      { publicKey: key.publicKey },
      {
        Authorization: `Bearer ${token({ email: OWNER, email_verified: true }, 'real-signature')}`,
      },
    );
    expect(good.status).toBe(201);
    const bad = await post(
      { publicKey: key.publicKey },
      {
        Authorization: `Bearer ${token({ email: OWNER, email_verified: true }, 'bad-signature')}`,
      },
    );
    expect(bad.status).toBe(403);
    expect(verified).toHaveLength(2);
  });

  it('answers bad_request for anything but one Ed25519 public key, so no lifetime or name can be asked for (WES-3)', async () => {
    const ed = throwaway('shape').publicKey;
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaLine = `ssh-rsa ${Buffer.from('x').toString('base64')}`;
    for (const body of [
      {},
      { publicKey: ed, validBefore: '2099-01-01T00:00:00Z' },
      { publicKey: ed, principal: 'root' },
      { publicKey: rsaLine },
      { publicKey: rsa.publicKey.export({ type: 'spki', format: 'pem' }) },
      { publicKey: 'ssh-ed25519 AAAA' },
      { publicKey: `ssh-ed25519 ${Buffer.from('short').toString('base64')}` },
      { publicKey: `${ed} ${'x'.repeat(2000)}` },
      [ed],
    ]) {
      const res = await post(body, { Authorization: checkedBy(OWNER) });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'bad_request' });
    }
    expect(signs).toBe(0);
  });

  it('answers bad_request to a body that is not JSON, without quoting it (WES-3)', async () => {
    const res = await fetch(`${url}/v1/ssh-certificates`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: checkedBy(OWNER),
      },
      body: '{"publicKey": secret-words',
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      code: 'bad_request',
      title: 'Bad request',
    });
    expect(text).not.toContain('secret-words');
    expect(signs).toBe(0);
  });

  it('answers a plain server error when Cloud KMS cannot sign, with the error line and our own words in the log (WES-3)', async () => {
    failSigning = true;
    logs.length = 0;
    const res = await post(
      { publicKey: throwaway('kms').publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      type: 'about:blank',
      title: 'Internal server error',
      status: 500,
    });
    expect(lastEvent()['error']).toMatchObject({
      code: 'signing_failed',
      message: 'shell-ca could not sign the certificate',
    });
    const errorLine = entries().find((e) => e['event'] === 'error');
    expect(errorLine?.['stack_trace']).toContain('Cloud KMS answered 503');
    expect(errorLine?.['ref']).toBe(lastEvent()['ref' as never]);
    expect(unlistedLogFields(entries())).toEqual([]);
  });

  it('gives no certificate when the signature does not match shell-ca (WES-3)', async () => {
    signWith = other.privateKey;
    const res = await post(
      { publicKey: throwaway('mismatch').publicKey },
      { Authorization: checkedBy(OWNER) },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('certificate');
    expect(lastEvent()['error']).toMatchObject({ code: 'signing_failed' });
  });
});

describe('a token Cloud Run did not check (a local run)', () => {
  // google-auth-library's own check, with a local RSA key standing in for Google's.
  const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const client = new OAuth2Client();
  beforeAll(() => {
    vi.spyOn(client, 'getFederatedSignonCertsAsync').mockResolvedValue({
      certs: {
        test: google.publicKey.export({
          type: 'spki',
          format: 'pem',
        }) as string,
      },
    } as never);
  });
  const signed = (aud: string) => {
    const now = Math.floor(Date.now() / 1000);
    const head = b64url({ alg: 'RS256', kid: 'test', typ: 'JWT' });
    const body = b64url({
      iss: 'https://accounts.google.com',
      aud,
      email: OWNER,
      email_verified: true,
      iat: now,
      exp: now + 300,
    });
    const sig = sign(
      'sha256',
      Buffer.from(`${head}.${body}`),
      google.privateKey,
    ).toString('base64url');
    return `${head}.${body}.${sig}`;
  };

  it('is accepted only when it was made for gcloud, not for some other site (WES-3)', async () => {
    const verify = googleVerifier(GCLOUD_AUDIENCE, client);
    await expect(verify(signed(GCLOUD_AUDIENCE))).resolves.toMatchObject({
      email: OWNER,
    });
    await expect(
      verify(signed('another-site.apps.googleusercontent.com')),
    ).rejects.toThrow();
  });
});

describe('shell-signer starting with its settings', () => {
  it('starts with an empty caller list, so nobody gets a certificate, and refuses to start with the list missing or malformed (CWA-5)', () => {
    expect(
      shellSignerConfig({ ...settings, ALLOWED_CALLERS: '' }).callers.size,
    ).toBe(0);
    const broken: [Record<string, string | undefined>, string][] = [
      [{ ALLOWED_CALLERS: undefined }, 'ALLOWED_CALLERS is missing'],
      [{ ALLOWED_CALLERS: 'owner' }, 'ALLOWED_CALLERS holds a malformed email'],
      [{ SHELL_ENVIRONMENT: 'staging' }, 'SHELL_ENVIRONMENT is neither'],
      [{ SHELL_ENVIRONMENT: undefined }, 'SHELL_ENVIRONMENT is missing'],
      [{ KMS_KEY_VERSION: 'shell-ca' }, 'KMS_KEY_VERSION is malformed'],
    ];
    for (const [change, message] of broken) {
      expect(() => shellSignerConfig({ ...settings, ...change })).toThrow(
        message,
      );
    }
  });
});
