// infra/k8s/surrealdb/scripts/validate.sh: a schema that can't be downloaded is asked for again, and
// a fault in a manifest never passes and never waits. kubectl, kubeconform, sleep and timeout are stand-ins,
// so nothing here uses the network or takes real time.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const script = fileURLToPath(
  new URL('../../../infra/k8s/surrealdb/scripts/validate.sh', import.meta.url),
);
const OVERLAYS = 4;

// What kubeconform v0.8.0 prints, and its exit code.
const ok = 'exit 0';
const outage =
  'echo "stdin - Secret a failed validation: failed downloading schema at https://x: 504"; echo "Summary: 2 resources found parsing stdin - Valid: 1, Invalid: 0, Errors: 1, Skipped: 0"; exit 1';
const wrong =
  'echo "stdin - Service a is invalid"; echo "Summary: 1 resource found parsing stdin - Valid: 0, Invalid: 1, Errors: 0, Skipped: 0"; exit 1';
const unknown =
  'echo "stdin - Thing a failed validation: could not find schema for Thing"; echo "Summary: 1 resource found parsing stdin - Valid: 0, Invalid: 0, Errors: 1, Skipped: 0"; exit 1';
// Over its time while another schema was downloading: no summary.
const wrongThenTimeout = 'echo "stdin - Service a is invalid"; exit 124';
const unreadable =
  'echo "stdin - failed validation: error unmarshalling resource: yaml: line 2"; ' +
  outage;
const wrongInOutage = `${'echo "stdin - Service a is invalid"; ' + outage.replace('Invalid: 0', 'Invalid: 1')}`;
const wrongNamedLikeAnOutage =
  'echo "stdin - ConfigMap a is invalid: additional properties failed downloading schema not allowed"; exit 1';
const unknownInOutage = `echo "stdin - Thing a failed validation: could not find schema for Thing"; ${outage}`;

/**
 * Runs the script; kubeconform's nth call does `calls[n]`, and every later one the last. `started`:
 * how many seconds ago the script began (bash takes SECONDS from its environment).
 */
function validate(calls, { kubectl = 'echo manifest', started = 0 } = {}) {
  const bin = tempFolder('validate-');
  const tool = (name, body) =>
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, {
      mode: 0o755,
    });
  tool('kubectl', kubectl);
  tool('timeout', `echo "$1" >> "${bin}/limits"; shift; exec "$@"`);
  tool('sleep', `echo "$1" >> "${bin}/waits"`);
  const cases = calls.map(
    (c, i) => `${i === calls.length - 1 ? '*' : i + 1}) ${c} ;;`,
  );
  tool(
    'kubeconform',
    `cat > /dev/null; echo x >> "${bin}/calls"\ncase "$(wc -l < "${bin}/calls" | tr -d ' ')" in\n${cases.join('\n')}\nesac`,
  );
  const { status } = spawnSync('bash', [script], {
    env: {
      ...process.env,
      SECONDS: String(started),
      PATH: `${bin}:${process.env.PATH}`,
    },
  });
  const lines = (file) =>
    existsSync(join(bin, file))
      ? readFileSync(join(bin, file), 'utf8').trim().split('\n')
      : [];
  return {
    status,
    calls: lines('calls').length,
    waits: lines('waits'),
    limits: lines('limits').map(Number),
  };
}

test('validate.sh checks again after a failed download, then every overlay', () => {
  const { status, calls, waits } = validate([ok, outage, outage, ok]);
  assert.deepEqual(
    { status, calls, waits },
    {
      status: 0,
      calls: 3 + OVERLAYS,
      waits: ['10', '20'],
    },
  );
});

test('validate.sh fails when the site stays down, its waits under 5 minutes in all', () => {
  const { status, calls, waits } = validate([outage]);
  assert.equal(status, 1);
  assert.equal(calls, waits.length + 1);
  assert.ok(waits.reduce((sum, w) => sum + Number(w), 0) < 300);
});

test('validate.sh near its 5 minutes gives each check only the time left, and waits no longer than that', () => {
  const { status, waits, limits } = validate([outage], { started: 280 });
  assert.notEqual(status, 0);
  assert.ok(limits.length > 0 && limits.every((s) => s > 0 && s <= 20));
  assert.ok(waits.reduce((sum, w) => sum + Number(w), 0) < 20);
});

for (const [what, call] of [
  ['a wrong manifest', wrong],
  ['an unknown kind', unknown],
  ['a wrong manifest beside a failed download', wrongInOutage],
  ['a wrong manifest in a check that ran out of time', wrongThenTimeout],
  ['a wrong manifest whose field reads like an outage', wrongNamedLikeAnOutage],
  ['an unreadable manifest beside a failed download', unreadable],
  ['an unknown kind beside a failed download', unknownInOutage],
]) {
  test(`validate.sh fails at once on ${what}, though the overlays after it are fine`, () => {
    const { status, calls, waits } = validate([ok, call, ok]);
    assert.notEqual(status, 0);
    assert.deepEqual({ calls, waits }, { calls: 2, waits: [] });
  });
}

test('validate.sh fails at once when an overlay can’t be rendered', () => {
  const { status, calls, waits } = validate([ok], { kubectl: 'exit 3' });
  assert.deepEqual(
    { status, calls, waits },
    { status: 3, calls: 0, waits: [] },
  );
});
