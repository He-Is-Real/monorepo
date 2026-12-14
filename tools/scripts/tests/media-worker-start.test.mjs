// apps/media-worker/image/start.sh, the worker image's entry point (CWA-31): `check` names what
// the image is missing; `run` refuses settings it cannot trust, writes Dapr's components for the
// machine's project, gives Dapr the transcribe-jobs component only when transcription is exactly
// on (REQ-TRN-018), starts the worker, waits until it listens and only then starts Dapr, with two
// API tokens made at each start that reach no file and no output, and stops both when either
// stops or the container is told to stop. The real script runs unchanged on a throwaway machine
// (./worker-machine.mjs) at its installed path, with the repository's Dapr components at
// /opt/media-worker/dapr. Node, Dapr and ffmpeg are stand-ins on PATH: the worker records what it
// was started with and listens on its port (nc) only once the script has waited for it (the
// stand-in `sleep` the script's wait calls marks that), so Dapr started too early finds the port
// closed; Dapr records whether the worker's port was open when it started, its arguments and the
// components it was given, then stops, which ends the run, or keeps running when asked. The
// recogniser check runs the image's real python3 on the script's own program, with empty stand-in
// modules for onnx_asr, onnxruntime and py3langid at /stand-ins/python and model files of the
// test's own. The image's own tests run the real worker and Dapr. Skipped where Podman is not
// installed.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  inRepo,
  put,
  runOnMachine,
  skip,
  traceFolder,
  until,
  workFolder,
} from './worker-machine.mjs';

const work = workFolder('media-worker-start');
const stubs = join(work, 'stubs');
const SETTINGS =
  'TRANSCRIBE_ENABLED|RECOGNISER_SCRIPT|RECOGNISER_IMAGE|GOOGLE_APPLICATION_CREDENTIALS|WORKER_IDENTITY_DIR|MEDIA_WORKER_DEFAULT_PICTURE|APP_PORT|APP_API_TOKEN|DAPR_API_TOKEN';
// The worker: --check passes only for the build the script must check, and only when it is there.
// Run, it opens its port only after the script's first wait (/report/waited), and ends by itself
// when /report/stop-worker appears; on SIGTERM or when ending it records /report/worker-ended.
put(
  join(stubs, 'node'),
  `#!/bin/sh
case "$1" in
--version) echo "\${STUB_NODE_VERSION:-v24.11.1}" ;;
--check)
  [ "$#" -eq 2 ] && [ "$2" = /opt/media-worker/main.js ] && [ -f "$2" ] || { echo "node: cannot find $2" >&2; exit 1; }
  ;;
*)
  { echo "args $*"; env | grep -E '^(${SETTINGS})=' | sort; } >/report/node
  [ -z "$STUB_WORKER_STOPS" ] || exit 1
  while [ ! -e /report/waited ]; do /bin/sleep 0.05; done
  nc -lk 127.0.0.1 "$APP_PORT" </dev/null >/dev/null &
  nc=$!
  trap 'kill $nc; : >/report/worker-ended; exit 0' TERM
  while [ ! -e /report/stop-worker ]; do /bin/sleep 0.05; done
  kill $nc
  : >/report/worker-ended
  exit 1
  ;;
esac
`,
  0o755,
);
put(
  join(stubs, 'sleep'),
  '#!/bin/sh\n: >/report/waited\nexec /bin/sleep "$@"\n',
  0o755,
);
put(
  join(stubs, 'daprd'),
  `#!/bin/sh
[ -z "$STUB_NO_DAPRD" ] || exit 127
case "$1" in
--version) echo 1.16.0 ;;
*)
  if nc -z 127.0.0.1 "$APP_PORT"; then echo open; else echo closed; fi >/report/worker-port-at-dapr-start
  echo "$*" >/report/daprd
  env | grep -E '^(APP_API_TOKEN|DAPR_API_TOKEN)=' | sort >/report/daprd.env
  prev= i=0
  for a; do
    if [ "$prev" = --resources-path ]; then i=$((i + 1)); cp -r "$a" "/report/resources-$i"; fi
    prev=$a
  done
  [ -n "$STUB_DAPRD_RUNS" ] || exit 0
  trap ': >/report/daprd-ended; exit 0' TERM
  : >/report/daprd-running
  while :; do /bin/sleep 0.05; done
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

const MACHINE = {
  GCP_PROJECT: 'heisreal-test1',
  WORKER_IDENTITY_DIR: '/run/media-worker/identity',
  MEDIA_WORKER_WORK_DIR: '/var/lib/media-worker',
  // An old setting the script must not pass on to the worker.
  RECOGNISER_IMAGE: 'ghcr.io/example/recogniser',
};

// After the run: the work folder's mode, then every file left on the machine that holds either
// token, leaving out the test's own records (/report), the kernel's (/proc, /sys, /dev but not
// the writable /dev/shm and /dev/mqueue) and the trace; the last line says the search ran. It
// sees what is there once the script has ended, not a file written and removed meanwhile.
const AFTER = `stat -c %a /var/lib/media-worker
sed -n 's/^\\(APP_API_TOKEN\\|DAPR_API_TOKEN\\)=//p' /report/node >/report/tokens 2>/dev/null
[ -s /report/tokens ] || exit 0
{ find / \\( -path /proc -o -path /sys -o -path /dev -o -path /report${
  traceFolder ? ` -o -path '${traceFolder}'` : ''
} \\) -prune -o -type f -print0
  find /dev/shm /dev/mqueue -type f -print0 2>/dev/null
} | xargs -0 grep -lF -f /report/tokens 2>/dev/null | sed 's/^/holds a token: /'
echo 'token search done'`;

let n = 0;
/**
 * The image started with args and env (a setting undefined is left out), dapr as its components
 * and the files in image ({ [path on the machine]: path here }, read-only); meanwhile as
 * runOnMachine's, given also the run's report folder.
 */
async function start({
  args = [],
  env = MACHINE,
  dapr = inRepo('apps/media-worker/dapr'),
  image = {},
  meanwhile,
} = {}) {
  const report = join(work, `run-${(n += 1)}`);
  mkdirSync(report, { recursive: true });
  const mounts = { '/opt/media-worker/dapr': `${dapr}:ro`, '/report': report };
  for (const [at, from] of Object.entries(image)) mounts[at] = `${from}:ro`;
  const r = await runOnMachine({
    script: 'apps/media-worker/image/start.sh',
    installed: '/usr/local/bin/media-worker',
    args,
    stubs,
    env: Object.fromEntries(
      Object.entries(env).filter(([, v]) => v !== undefined),
    ),
    mounts,
    after: meanwhile ? undefined : AFTER,
    meanwhile: meanwhile && ((name) => meanwhile(name, report)),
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
    workMode: r.after?.split('\n')[0],
    tokenFiles: (r.after ?? '')
      .split('\n')
      .filter((l) => l.startsWith('holds a token: ')),
    portAtDaprStart: read('worker-port-at-dapr-start')?.trim(),
    workerEnded: existsSync(join(report, 'worker-ended')),
    daprdEnded: existsSync(join(report, 'daprd-ended')),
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

/**
 * The tokens: URL-safe, the same for the worker and Dapr, two of them, in no file left on the
 * machine and not in the output. A failure names the token, never its value: the log is public.
 */
function tokensKept(r) {
  for (const name of ['APP_API_TOKEN', 'DAPR_API_TOKEN']) {
    const token = r.worker[name];
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(token ?? ''), `${name} malformed`);
    assert.ok(r.daprdEnv[name] === token, `${name} differs for Dapr`);
    assert.ok(
      !r.stdout.includes(token) && !r.stderr.includes(token),
      `${name} printed`,
    );
  }
  assert.ok(
    r.worker.APP_API_TOKEN !== r.worker.DAPR_API_TOKEN,
    'the two tokens are the same',
  );
  assert.ok(r.after.includes('token search done'), 'the token search ran');
  assert.deepEqual(r.tokenFiles, []);
}

test(
  "with transcription off, starts the worker, then Dapr with the media-jobs component only, for the machine's project (REQ-TRN-018)",
  { skip },
  async () => {
    const r = await start();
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
    assert.equal(r.workMode, '700');
    // Dapr's sidecar asks the worker for its subscription at start: the worker already listens.
    assert.equal(r.portAtDaprStart, 'open');
    // Dapr stopping stops the worker and ends the run with an error, so systemd starts the
    // container again.
    assert.ok(r.workerEnded, 'the worker still runs');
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
  async () => {
    const r = await start({ env: { ...MACHINE, TRANSCRIBE_ENABLED: 'true' } });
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
    assert.equal(r.portAtDaprStart, 'open');
    assert.equal(r.status, 1);
  },
);

test(
  'makes new API tokens at every start: no file left on the machine holds them, and no output (CWA-31)',
  { skip },
  async () => {
    const first = await start();
    const second = await start();
    tokensKept(first);
    tokensKept(second);
    for (const name of ['APP_API_TOKEN', 'DAPR_API_TOKEN'])
      assert.ok(
        first.worker[name] !== second.worker[name],
        `${name} is the same at the second start`,
      );
  },
);

test(
  'when the worker stops while running, stops Dapr and ends with an error (CWA-31)',
  { skip },
  async () => {
    const r = await start({
      env: { ...MACHINE, STUB_DAPRD_RUNS: '1' },
      meanwhile: async (_, report) => {
        await until(
          () => existsSync(join(report, 'daprd-running')),
          'Dapr starting',
        );
        writeFileSync(join(report, 'stop-worker'), '');
      },
    });
    assert.ok(r.daprdEnded, 'Dapr still runs');
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /media-worker: the worker or Dapr's sidecar stopped/,
    );
  },
);

for (const signal of ['TERM', 'INT']) {
  test(
    `on SIG${signal} (the container told to stop), stops the worker and Dapr and ends cleanly (CWA-31)`,
    { skip },
    async () => {
      const r = await start({
        env: { ...MACHINE, STUB_DAPRD_RUNS: '1' },
        meanwhile: async (name, report) => {
          await until(
            () => existsSync(join(report, 'daprd-running')),
            'Dapr starting',
          );
          const kill = spawnSync('podman', ['kill', '--signal', signal, name]);
          assert.equal(kill.status, 0, String(kill.stderr));
        },
      });
      assert.ok(r.workerEnded, 'the worker still runs');
      assert.ok(r.daprdEnded, 'Dapr still runs');
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /stopped/);
    },
  );
}

for (const value of ['True', 'yes', '1', 'true ']) {
  test(
    `refuses TRANSCRIBE_ENABLED=${JSON.stringify(value)}: on only when exactly true, and nothing starts (REQ-TRN-018)`,
    { skip },
    async () => {
      const r = await start({ env: { ...MACHINE, TRANSCRIBE_ENABLED: value } });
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
  test(`refuses a GCP_PROJECT ${what}: nothing starts`, { skip }, async () => {
    const r = await start({ env: { ...MACHINE, GCP_PROJECT: project } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /media-worker: GCP_PROJECT is missing or malformed/);
    assert.equal(r.node, undefined);
  });
}

for (const name of ['WORKER_IDENTITY_DIR', 'MEDIA_WORKER_WORK_DIR']) {
  test(
    `refuses to start without ${name}: nothing starts`,
    { skip },
    async () => {
      const r = await start({ env: { ...MACHINE, [name]: undefined } });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, new RegExp(`${name} is missing`));
      assert.equal(r.node, undefined);
    },
  );
}

test('refuses an unknown command', { skip }, async () => {
  const r = await start({ args: ['serve'] });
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
  async () => {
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
    const r = await start({ dapr });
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
  async () => {
    const r = await start({ env: { ...MACHINE, STUB_WORKER_STOPS: '1' } });
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      /media-worker: the worker stopped \(see its last log line\)/,
    );
    assert.equal(r.daprd, undefined);
  },
);

// What the image holds for `check`: the worker's build, the recogniser, its two models and the
// Python modules it imports (empty stand-ins).
const BUILD = join(work, 'image/main.js');
put(BUILD, '// the worker\n');
const RECOGNISER = join(work, 'image/recogniser');
put(join(RECOGNISER, 'recognise.py'), '# the recogniser\n');
const MODELS = join(work, 'image/models');
put(join(MODELS, 'parakeet/encoder-model.int8.onnx'), 'model\n');
put(join(MODELS, 'silero/silero_vad.onnx'), 'model\n');
const MODULES = ['onnx_asr', 'onnxruntime', 'py3langid'];
const PYTHON = join(work, 'image/python');
for (const m of MODULES) put(join(PYTHON, `${m}.py`), '');
const IMAGE = {
  '/opt/media-worker/main.js': BUILD,
  '/opt/recogniser': RECOGNISER,
  '/models': MODELS,
  '/stand-ins/python': PYTHON,
};

/** IMAGE with what removed: the build, or a file of the recogniser's folders (path in folder). */
function without(at, file) {
  if (!file)
    return Object.fromEntries(Object.entries(IMAGE).filter(([k]) => k !== at));
  const copy = join(work, `image-without-${(n += 1)}`);
  cpSync(IMAGE[at], copy, { recursive: true });
  rmSync(join(copy, file));
  return { ...IMAGE, [at]: copy };
}

test(
  'check: with Node 24, the build, daprd, ffmpeg and the recogniser all there, says so and starts nothing (CWA-31)',
  { skip },
  async () => {
    const r = await start({ args: ['check'], env: {}, image: IMAGE });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stderr,
      'media-worker: Node, ffmpeg, daprd and the recogniser are here\n',
    );
    assert.equal(r.node, undefined);
    assert.equal(r.daprd, undefined);
  },
);

for (const [what, env, image, says] of [
  [
    'Node 22 in place of 24',
    { STUB_NODE_VERSION: 'v22.20.0' },
    IMAGE,
    /Node 24 is missing/,
  ],
  [
    "the worker's build missing",
    {},
    without('/opt/media-worker/main.js'),
    /the worker's build is missing/,
  ],
  ['daprd missing', { STUB_NO_DAPRD: '1' }, IMAGE, /daprd is missing/],
  ['ffmpeg missing', { STUB_NO_FFMPEG: '1' }, IMAGE, /ffmpeg is missing/],
  [
    'the speech model missing',
    {},
    without('/models', 'parakeet/encoder-model.int8.onnx'),
    /\/models\/parakeet\/encoder-model\.int8\.onnx is missing\n.*the recogniser is incomplete/s,
  ],
  [
    'the voice-activity model missing',
    {},
    without('/models', 'silero/silero_vad.onnx'),
    /\/models\/silero\/silero_vad\.onnx is missing\n.*the recogniser is incomplete/s,
  ],
  [
    'recognise.py missing',
    {},
    without('/opt/recogniser', 'recognise.py'),
    /\/opt\/recogniser\/recognise\.py is missing\n.*the recogniser is incomplete/s,
  ],
  ...MODULES.map((m) => [
    `the Python module ${m} missing`,
    {},
    without('/stand-ins/python', `${m}.py`),
    new RegExp(`No module named '${m}'[^]*the recogniser is incomplete`),
  ]),
]) {
  test(`check: with ${what}, fails naming it (CWA-31)`, { skip }, async () => {
    const r = await start({ args: ['check'], env, image });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`${says.source}`, says.flags));
    assert.doesNotMatch(r.stderr, /are here/);
  });
}
