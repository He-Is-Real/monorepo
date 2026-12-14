// apps/media-worker/image/start.sh, the worker image's entry point (CWA-31): `check` names what
// the image is missing; `run` refuses settings it cannot trust, writes Dapr's components for the
// machine's project, gives Dapr the transcribe-jobs component only when transcription is exactly
// on (REQ-TRN-018), starts the worker and then Dapr with two API tokens made at start, and ends
// with an error when either stops. The real script runs unchanged on a throwaway machine
// (./worker-machine.mjs) at its installed path, with the repository's Dapr components at
// /opt/media-worker/dapr. Node, Dapr, ffmpeg and Python are stand-ins on PATH: the worker records
// what it was started with and listens on its port (nc); Dapr records its arguments and the
// components it was given, then stops, which ends the run. The image's own tests run the real
// worker and Dapr. Skipped where Podman is not installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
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

const work = workFolder('media-worker-start');
const stubs = join(work, 'stubs');
const SETTINGS =
  'TRANSCRIBE_ENABLED|RECOGNISER_SCRIPT|RECOGNISER_IMAGE|GOOGLE_APPLICATION_CREDENTIALS|WORKER_IDENTITY_DIR|MEDIA_WORKER_DEFAULT_PICTURE|APP_PORT|APP_API_TOKEN|DAPR_API_TOKEN';
put(
  join(stubs, 'node'),
  `#!/bin/sh
case "$1" in
--version) echo "\${STUB_NODE_VERSION:-v24.11.1}" ;;
--check) [ -z "$STUB_NO_BUILD" ] || { echo "node: cannot find $2" >&2; exit 1; } ;;
*)
  { echo "args $*"; env | grep -E '^(${SETTINGS})=' | sort; } >/report/node
  [ -z "$STUB_WORKER_STOPS" ] || exit 1
  exec nc -lk 127.0.0.1 "$APP_PORT" </dev/null >/dev/null
  ;;
esac
`,
  0o755,
);
put(
  join(stubs, 'daprd'),
  `#!/bin/sh
[ -z "$STUB_NO_DAPRD" ] || exit 127
case "$1" in
--version) echo 1.16.0 ;;
*)
  echo "$*" >/report/daprd
  env | grep -E '^(APP_API_TOKEN|DAPR_API_TOKEN)=' | sort >/report/daprd.env
  prev= i=0
  for a; do
    if [ "$prev" = --resources-path ]; then i=$((i + 1)); cp -r "$a" "/report/resources-$i"; fi
    prev=$a
  done
  ;;
esac
`,
  0o755,
);
put(
  join(stubs, 'ffmpeg'),
  '#!/bin/sh\n[ -z "$STUB_NO_FFMPEG" ] || exit 127\n',
  0o755,
);
put(
  join(stubs, 'python3'),
  '#!/bin/sh\n[ -z "$STUB_RECOGNISER_INCOMPLETE" ] || { echo "/models/silero/silero_vad.onnx is missing" >&2; exit 1; }\n',
  0o755,
);

const MACHINE = {
  GCP_PROJECT: 'heisreal-test1',
  WORKER_IDENTITY_DIR: '/run/media-worker/identity',
  MEDIA_WORKER_WORK_DIR: '/var/lib/media-worker',
  // An old setting the script must not pass on to the worker.
  RECOGNISER_IMAGE: 'ghcr.io/example/recogniser',
};

let n = 0;
/** The image started with args and env (a setting undefined is left out), and dapr as its components. */
function start({
  args = [],
  env = MACHINE,
  dapr = inRepo('apps/media-worker/dapr'),
} = {}) {
  const report = join(work, `run-${(n += 1)}`);
  mkdirSync(report, { recursive: true });
  const r = runOnMachine({
    script: 'apps/media-worker/image/start.sh',
    installed: '/usr/local/bin/media-worker',
    args,
    stubs,
    env: Object.fromEntries(
      Object.entries(env).filter(([, v]) => v !== undefined),
    ),
    mounts: { '/opt/media-worker/dapr': `${dapr}:ro`, '/report': report },
    after: 'stat -c %a /var/lib/media-worker',
  });
  const read = (name) =>
    existsSync(join(report, name))
      ? readFileSync(join(report, name), 'utf8')
      : undefined;
  const settings = (text) =>
    Object.fromEntries(
      (text ?? '')
        .split('\n')
        .filter((l) => l.includes('='))
        .map((l) => l.split(/=(.*)/s, 2)),
    );
  return {
    ...r,
    node: read('node'),
    worker: settings(read('node')),
    daprd: read('daprd'),
    daprdEnv: settings(read('daprd.env')),
    components: readdirSync(report)
      .filter((f) => f.startsWith('resources-'))
      .sort()
      .map((f) =>
        Object.fromEntries(
          readdirSync(join(report, f)).map((y) => [
            y,
            readFileSync(join(report, f, y), 'utf8'),
          ]),
        ),
      ),
  };
}

/** The tokens: made fresh, URL-safe, the same for the worker and Dapr, and never in the output. */
function tokensKept(r) {
  for (const name of ['APP_API_TOKEN', 'DAPR_API_TOKEN']) {
    const token = r.worker[name];
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(r.daprdEnv[name], token);
    assert.ok(
      !r.stdout.includes(token) && !r.stderr.includes(token),
      `${name} printed`,
    );
  }
  assert.notEqual(r.worker.APP_API_TOKEN, r.worker.DAPR_API_TOKEN);
}

test(
  "with transcription off, starts the worker, then Dapr with the media-jobs component only, for the machine's project (REQ-TRN-018)",
  { skip },
  () => {
    const r = start();
    assert.equal(r.node.split('\n')[0], 'args /opt/media-worker/main.js');
    assert.equal(r.worker.TRANSCRIBE_ENABLED, 'false');
    assert.equal(r.worker.RECOGNISER_SCRIPT, undefined);
    assert.equal(r.worker.RECOGNISER_IMAGE, undefined);
    assert.equal(
      r.worker.GOOGLE_APPLICATION_CREDENTIALS,
      '/run/media-worker/identity/credentials.json',
    );
    assert.equal(r.worker.APP_PORT, '7341');
    assert.equal(r.daprd.match(/--resources-path/g).length, 1);
    assert.match(
      r.daprd,
      /--app-id media-worker --app-port 7341 --app-channel-address 127\.0\.0\.1 /,
    );
    assert.match(r.daprd, /--config \/opt\/media-worker\/dapr\/config\.yaml /);
    assert.deepEqual(Object.keys(r.components[0]), ['media-jobs.yaml']);
    assert.match(
      r.components[0]['media-jobs.yaml'],
      /^ {6}value: heisreal-test1$/m,
    );
    assert.doesNotMatch(r.components[0]['media-jobs.yaml'], /heisreal-dev$/m);
    assert.equal(r.components.length, 1);
    tokensKept(r);
    assert.equal(r.after.trim(), '700');
    // Dapr stopping ends the run with an error, so systemd starts the container again.
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /media-worker: the worker or Dapr's sidecar stopped/,
    );
  },
);

test(
  'with transcription on, hands the worker the recogniser and Dapr the transcribe-jobs component too (REQ-TRN-018)',
  { skip },
  () => {
    const r = start({ env: { ...MACHINE, TRANSCRIBE_ENABLED: 'true' } });
    assert.equal(r.worker.TRANSCRIBE_ENABLED, 'true');
    assert.equal(r.worker.RECOGNISER_SCRIPT, '/opt/recogniser/recognise.py');
    assert.equal(r.daprd.match(/--resources-path/g).length, 2);
    assert.deepEqual(
      r.components.map((c) => Object.keys(c)),
      [['media-jobs.yaml'], ['transcribe-jobs.yaml']],
    );
    assert.match(
      r.components[1]['transcribe-jobs.yaml'],
      /^ {6}value: heisreal-test1$/m,
    );
    tokensKept(r);
    assert.equal(r.status, 1);
  },
);

for (const value of ['True', 'yes', '1', 'true ']) {
  test(
    `refuses TRANSCRIBE_ENABLED=${JSON.stringify(value)}: on only when exactly true, and nothing starts (REQ-TRN-018)`,
    { skip },
    () => {
      const r = start({ env: { ...MACHINE, TRANSCRIBE_ENABLED: value } });
      assert.equal(r.status, 1);
      assert.match(
        r.stderr,
        /media-worker: TRANSCRIBE_ENABLED must be true or false/,
      );
      assert.equal(r.node, undefined);
      assert.equal(r.daprd, undefined);
    },
  );
}

for (const [what, project] of [
  ['missing', undefined],
  ['empty', ''],
  ['in capitals', 'Heisreal-dev'],
  ['too short', 'heis'],
  ['ending in a hyphen', 'heisreal-dev-'],
  ['with a slash', 'heisreal/dev'],
]) {
  test(`refuses a GCP_PROJECT ${what}: nothing starts`, { skip }, () => {
    const r = start({ env: { ...MACHINE, GCP_PROJECT: project } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /media-worker: GCP_PROJECT is missing or malformed/);
    assert.equal(r.node, undefined);
  });
}

for (const name of ['WORKER_IDENTITY_DIR', 'MEDIA_WORKER_WORK_DIR']) {
  test(`refuses to start without ${name}: nothing starts`, { skip }, () => {
    const r = start({ env: { ...MACHINE, [name]: undefined } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`${name} is missing`));
    assert.equal(r.node, undefined);
  });
}

test('refuses an unknown command', { skip }, () => {
  const r = start({ args: ['serve'] });
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    /media-worker: unknown command serve \(run or check\)/,
  );
  assert.equal(r.node, undefined);
});

test(
  'refuses Dapr components that do not name the project it can set: nothing starts',
  { skip },
  () => {
    const dapr = join(work, 'dapr-other-project');
    cpSync(inRepo('apps/media-worker/dapr'), dapr, { recursive: true });
    const file = join(dapr, 'components/media-jobs.yaml');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        'value: heisreal-dev',
        'value: heisreal-prod',
      ),
    );
    const r = start({ dapr });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /media-worker: no projectId in components\/media-jobs\.yaml/,
    );
    assert.equal(r.node, undefined);
  },
);

test(
  'when the worker stops at start, ends with an error and Dapr never starts',
  { skip },
  () => {
    const r = start({ env: { ...MACHINE, STUB_WORKER_STOPS: '1' } });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /media-worker: the worker stopped \(see its last log line\)/,
    );
    assert.equal(r.daprd, undefined);
  },
);

test(
  'check: with Node 24, the build, daprd, ffmpeg and the recogniser all there, says so and starts nothing (CWA-31)',
  { skip },
  () => {
    const r = start({ args: ['check'], env: {} });
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stderr,
      /media-worker: Node, ffmpeg, daprd and the recogniser are here/,
    );
    assert.equal(r.node, undefined);
    assert.equal(r.daprd, undefined);
  },
);

for (const [what, env, says] of [
  [
    'Node 22 in place of 24',
    { STUB_NODE_VERSION: 'v22.20.0' },
    /Node 24 is missing/,
  ],
  [
    "the worker's build missing",
    { STUB_NO_BUILD: '1' },
    /the worker's build is missing/,
  ],
  ['daprd missing', { STUB_NO_DAPRD: '1' }, /daprd is missing/],
  ['ffmpeg missing', { STUB_NO_FFMPEG: '1' }, /ffmpeg is missing/],
  [
    'a model missing',
    { STUB_RECOGNISER_INCOMPLETE: '1' },
    /the recogniser is incomplete/,
  ],
]) {
  test(`check: with ${what}, fails naming it (CWA-31)`, { skip }, () => {
    const r = start({ args: ['check'], env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`media-worker: ${says.source}`));
    assert.doesNotMatch(r.stderr, /are here/);
  });
}
