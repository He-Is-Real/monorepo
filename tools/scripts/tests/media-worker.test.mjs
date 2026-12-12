// tools/scripts/media-worker.sh --check-ffmpeg against a stub `ffmpeg` on PATH: the start
// script's ffmpeg check alone, never the worker, Dapr, the network or the cloud. The long
// encoder list guards PR #382: under pipefail, `ffmpeg -encoders | grep -q libx264` failed
// when grep stopped early (SIGPIPE), so a good ffmpeg was refused.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url)).replace(
  /\/$/,
  '',
);
const script = join(repo, 'tools/scripts/media-worker.sh');

const stubs = mkdtempSync(join(tmpdir(), 'media-worker-test-'));
after(() => rmSync(stubs, { recursive: true, force: true }));

// A bash stub, so a closed pipe kills it with SIGPIPE as it does the real ffmpeg. Its encoder
// list has libx264 near the top, then 20,000 more lines (~1 MB, far past a pipe's buffer).
const ffmpeg = ({ libx264 = true, decoders = ['webp', 'mjpeg'] } = {}) => {
  const dir = mkdtempSync(join(stubs, 'bin-'));
  const file = join(dir, 'ffmpeg');
  writeFileSync(
    file,
    `#!/usr/bin/env bash
case " $* " in
  *" -version "*) echo "ffmpeg version 7.1.1 Copyright (c) 2000-2025 the FFmpeg developers" ;;
  *" -encoders "*)
    echo "Encoders:"
    echo " V....D = Video"
    echo " ------"
    ${libx264 ? 'echo " V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)"' : ':'}
    for ((i = 0; i < 20000; i++)); do
      printf ' V....D fake%05d             A fake encoder to make the list long\\n' "$i"
    done ;;
  *" -decoders "*)
    echo "Decoders:"
    echo " ------"
    echo " V....D h264                 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10"
${decoders.map((d) => `    echo " VF...D ${d}                 ${d} pictures"`).join('\n')}
    ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(file, 0o755);
  return dir;
};

// The stub first, then node and the system's tools (sed, grep, head).
const check = (bin) =>
  spawnSync('bash', [script, '--check-ffmpeg'], {
    encoding: 'utf8',
    env: {
      PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: stubs,
    },
  });

test('a good ffmpeg with a long encoder list passes the check', () => {
  const r = check(ffmpeg());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /media-worker: ffmpeg is fine/);
});

test('an ffmpeg without libx264 is refused', () => {
  const r = check(ffmpeg({ libx264: false }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /media-worker: your ffmpeg has no libx264 encoder/);
});

test('an ffmpeg that cannot read webp is refused', () => {
  const r = check(ffmpeg({ decoders: ['mjpeg'] }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /media-worker: your ffmpeg can't read webp pictures/);
});

// TC9: transcription is off unless TRANSCRIBE_ENABLED is exactly `true`; a typo stops the start
// before anything else, so it never turns transcription on.
test('a TRANSCRIBE_ENABLED that is neither true nor false is refused (REQ-TRN-018)', () => {
  const r = spawnSync('bash', [script, '--check-ffmpeg'], {
    encoding: 'utf8',
    env: {
      PATH: [ffmpeg(), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: stubs,
      TRANSCRIBE_ENABLED: 'yes',
    },
  });
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    /media-worker: TRANSCRIBE_ENABLED must be true or false/,
  );
});
