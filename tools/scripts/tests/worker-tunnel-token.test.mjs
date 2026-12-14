// infra/worker-os/rootfs/usr/libexec/worker-os/tunnel-token fetches the machine's Cloudflare
// tunnel token from Secret Manager with the machine's own Google identity, keeps a copy on the
// machine's disk that only root and cloudflared can read, uses that copy when the fetch fails, and
// restarts the tunnel only when the token changed; it never prints the token (CWA-8a). The real
// script runs unchanged on a throwaway machine (./worker-machine.mjs) with the machine's identity
// and the kept copy in folders of the test's own. Google is a stand-in `curl` that answers each of
// its three services from files and records what was asked; systemd is a stand-in `systemctl`
// that records what it was told. Skipped where Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  inRepo,
  put,
  runOnMachine,
  skip,
  workFolder,
} from './worker-machine.mjs';

const work = workFolder('worker-tunnel-token');
const TOKEN = 'the-tunnel-token-for-the-test';
const OLD_TOKEN = 'the-old-tunnel-token-for-the-test';
const certificate = readFileSync(
  inRepo('tools/scripts/tests/fixtures/worker-machine/machine-certificate.pem'),
  'utf8',
);
const IDENTITY = {
  machine: 'cw-test',
  project: 'heisreal-dev',
  projectNumber: '123456789012',
  pool: 'worker-machines',
  provider: 'worker-ca',
  serviceAccount: 'media-worker@heisreal-dev.iam.gserviceaccount.com',
};

const stubs = join(work, 'stubs');
// Google: each service's answer is /google/<host>.json; /google/<host>.fail makes it refuse.
// Every request is recorded in /report/curl, one argument a line, a header file as its contents.
put(
  join(stubs, 'curl'),
  `#!/bin/sh
url= out= prev=
for a; do
  case "$a" in https://*) url=$a ;; esac
  [ "$prev" = -o ] && out=$a
  if [ "$prev" = -H ] && [ "\${a#@}" != "$a" ]; then echo "header $(cat "\${a#@}")"; else echo "arg $a"; fi
  prev=$a
done >>/report/curl
host=\${url#https://}
host=\${host%%/*}
if [ -e "/google/$host.fail" ]; then
  echo "curl: (22) The requested URL returned error: 403" >&2
  exit 22
fi
cp "/google/$host.json" "$out"
`,
  0o755,
);
put(
  join(stubs, 'systemctl'),
  '#!/bin/sh\necho "$*" >>/report/systemctl\n',
  0o755,
);

let n = 0;
/**
 * A machine enrolled with identity (fields left out when undefined), Google answering with token
 * unless a service in failing refuses, and kept as the copy on disk (none when undefined).
 */
async function machine({
  identity = IDENTITY,
  enrolled = true,
  secret = { payload: { data: Buffer.from(TOKEN).toString('base64') } },
  failing = [],
  kept,
  pem = certificate,
} = {}) {
  const dir = join(work, `machine-${(n += 1)}`);
  const paths = {
    identity: join(dir, 'identity'),
    keep: join(dir, 'worker-shell'),
    google: join(dir, 'google'),
    report: join(dir, 'report'),
  };
  for (const p of Object.values(paths)) mkdirSync(p, { recursive: true });
  if (enrolled) {
    put(join(paths.identity, 'identity.json'), JSON.stringify(identity));
    put(join(paths.identity, 'keys/current.pem'), pem, 0o600);
  }
  put(
    join(paths.google, 'sts.mtls.googleapis.com.json'),
    JSON.stringify({ access_token: 'federated-access-token' }),
  );
  put(
    join(paths.google, 'iamcredentials.mtls.googleapis.com.json'),
    JSON.stringify({ accessToken: 'media-worker-access-token' }),
  );
  put(
    join(paths.google, 'secretmanager.googleapis.com.json'),
    JSON.stringify(secret),
  );
  for (const host of failing) put(join(paths.google, `${host}.fail`), '');
  if (kept !== undefined) put(join(paths.keep, 'tunnel-token'), kept, 0o640);
  const r = await runOnMachine({
    script: 'infra/worker-os/rootfs/usr/libexec/worker-os/tunnel-token',
    installed: '/usr/libexec/worker-os/tunnel-token',
    stubs,
    mounts: {
      '/var/lib/worker-identity': `${paths.identity}:ro`,
      '/var/lib/worker-shell': paths.keep,
      '/google': `${paths.google}:ro`,
      '/report': paths.report,
    },
    after: 'stat -c "%a %U %G" /var/lib/worker-shell/tunnel-token',
  });
  const read = (name) => {
    const p = join(paths.report, name);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  };
  const keep = join(paths.keep, 'tunnel-token');
  // Whatever happened, the token is never printed.
  for (const t of [TOKEN, OLD_TOKEN]) {
    assert.ok(!r.stdout.includes(t), 'the token is on stdout');
    assert.ok(!r.stderr.includes(t), 'the token is on stderr');
  }
  return {
    ...r,
    curl: read('curl'),
    systemctl: read('systemctl'),
    kept: existsSync(keep) ? readFileSync(keep, 'utf8') : undefined,
    keptMode: existsSync(keep) ? statSync(keep).mode & 0o777 : undefined,
    keepFolder: readdirSync(paths.keep),
  };
}

test(
  "fetches the token with the machine's own certificate as the workers' account, keeps a copy only root and cloudflared can read, and (re)starts the tunnel (CWA-8a)",
  { skip },
  async () => {
    const r = await machine();
    assert.equal(r.status, 0, r.stderr);
    // 1. The certificate, as the subject token, to the federation's provider.
    const leaf = new X509Certificate(certificate).raw.toString('base64');
    assert.match(
      r.curl,
      /arg https:\/\/sts\.mtls\.googleapis\.com\/v1\/token\n/,
    );
    assert.ok(r.curl.includes(`arg subject_token=["${leaf}"]\n`));
    assert.ok(
      r.curl.includes(
        'arg audience=//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/worker-machines/providers/worker-ca\n',
      ),
    );
    assert.ok(
      r.curl.includes('arg /var/lib/worker-identity/keys/current.pem\n'),
    );
    // 2. That token acts as the workers' account; 3. whose token reads this machine's secret.
    assert.ok(
      r.curl.includes('header Authorization: Bearer federated-access-token\n'),
    );
    assert.ok(
      r.curl.includes(
        'arg https://iamcredentials.mtls.googleapis.com/v1/projects/-/serviceAccounts/media-worker@heisreal-dev.iam.gserviceaccount.com:generateAccessToken\n',
      ),
    );
    assert.ok(
      r.curl.includes(
        'header Authorization: Bearer media-worker-access-token\n',
      ),
    );
    assert.ok(
      r.curl.includes(
        'arg https://secretmanager.googleapis.com/v1/projects/heisreal-dev/secrets/worker-tunnel-cw-test/versions/latest:access\n',
      ),
    );
    assert.equal(r.kept, TOKEN);
    assert.equal(r.keptMode, 0o640);
    assert.equal(r.after.trim(), '640 root cloudflared');
    assert.deepEqual(r.keepFolder, ['tunnel-token']);
    assert.equal(r.systemctl, '--no-block restart worker-tunnel.service\n');
    assert.match(r.stderr, /new tunnel token kept; \(re\)starting the tunnel/);
  },
);

test(
  'with the same token as the copy kept, leaves the copy and only makes sure the tunnel runs (CWA-8a)',
  { skip },
  async () => {
    const r = await machine({ kept: TOKEN });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.kept, TOKEN);
    assert.equal(r.systemctl, '--no-block start worker-tunnel.service\n');
    assert.equal(r.stderr, '');
  },
);

test(
  'a changed token replaces the copy kept and restarts the tunnel (CWA-8a)',
  { skip },
  async () => {
    const r = await machine({ kept: OLD_TOKEN });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.kept, TOKEN);
    assert.equal(r.keptMode, 0o640);
    assert.deepEqual(r.keepFolder, ['tunnel-token']);
    assert.equal(r.systemctl, '--no-block restart worker-tunnel.service\n');
  },
);

// Each way the fetch can fail, from Google refusing a dead certificate to an empty secret.
const FAILURES = [
  {
    what: 'Google refuses the certificate',
    failing: ['sts.mtls.googleapis.com'],
    says: /Google refused the machine certificate/,
  },
  {
    what: "Google refuses to act as the workers' account",
    failing: ['iamcredentials.mtls.googleapis.com'],
    says: /could not act as media-worker@heisreal-dev\.iam\.gserviceaccount\.com/,
  },
  {
    what: 'the secret cannot be read',
    failing: ['secretmanager.googleapis.com'],
    says: /could not read secret worker-tunnel-cw-test/,
  },
  {
    what: 'the secret has no value',
    secret: { payload: {} },
    says: /the secret is empty/,
  },
  {
    what: 'the secret is empty',
    secret: { payload: { data: '' } },
    says: /the secret is empty/,
  },
];

for (const { what, failing, secret, says } of FAILURES) {
  test(
    `when ${what}, uses the copy kept on disk and starts the tunnel with it (CWA-8a)`,
    { skip },
    async () => {
      const r = await machine({ failing, secret, kept: OLD_TOKEN });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, says);
      assert.match(r.stderr, /using the tunnel token kept on disk/);
      assert.equal(r.kept, OLD_TOKEN);
      assert.deepEqual(r.keepFolder, ['tunnel-token']);
      assert.equal(r.systemctl, '--no-block start worker-tunnel.service\n');
    },
  );
  test(
    `when ${what} and no copy is kept, fails and keeps nothing`,
    { skip },
    async () => {
      const r = await machine({ failing, secret });
      assert.equal(r.status, 1);
      assert.match(r.stderr, says);
      assert.deepEqual(r.keepFolder, []);
      assert.equal(r.systemctl, '');
    },
  );
}

test(
  'before enrolment (no identity), fails without asking Google',
  { skip },
  async () => {
    const r = await machine({ enrolled: false });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /no machine identity yet \(\/var\/lib\/worker-identity\/identity\.json\)/,
    );
    assert.equal(r.curl, '');
    assert.equal(r.systemctl, '');
  },
);

test(
  'before enrolment, still starts the tunnel with a copy kept (CWA-8a)',
  { skip },
  async () => {
    const r = await machine({ enrolled: false, kept: OLD_TOKEN });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /using the tunnel token kept on disk/);
    assert.equal(r.systemctl, '--no-block start worker-tunnel.service\n');
    assert.equal(r.curl, '');
  },
);

// Each name goes into an address Google is asked: one missing, empty, or with a character that
// could change the address (a slash, a space) stops the script before any request.
const NAMES = {
  machine: 'machine name',
  project: 'project',
  projectNumber: 'project number',
  pool: 'pool',
  provider: 'provider',
  serviceAccount: 'service account',
};
for (const [field, name] of Object.entries(NAMES)) {
  for (const [kind, value] of [
    ['missing', undefined],
    ['with a slash', '../other'],
  ]) {
    test(
      `refuses an identity.json whose ${field} is ${kind}, without asking Google`,
      { skip },
      async () => {
        const r = await machine({ identity: { ...IDENTITY, [field]: value } });
        assert.equal(r.status, 1);
        assert.match(r.stderr, new RegExp(`identity.json has no ${name}`));
        assert.equal(r.curl, '');
        assert.deepEqual(r.keepFolder, []);
      },
    );
  }
}

test(
  'refuses a machine certificate it cannot read, without asking Google',
  { skip },
  async () => {
    const r = await machine({ pem: 'not a certificate\n' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read the certificate/);
    assert.equal(r.curl, '');
    assert.deepEqual(r.keepFolder, []);
  },
);
