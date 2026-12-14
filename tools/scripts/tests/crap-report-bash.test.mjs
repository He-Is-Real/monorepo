// The CRAP report's bash part (tools/scripts/crap-report.mjs, "Bash"): the complexity counted from
// shfmt's syntax tree, and coverage from bash's own trace matched to the tree's commands. Small
// fixture scripts run in real bash with the report's trace startup file; the trace's values never
// reach what the report keeps. Needs shfmt (mise.toml; CI installs it): skipped without it.
//
//   node --test tools/scripts/tests/crap-report-bash.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  bashCoverage,
  bashFunctions,
  bashTree,
  firstWord,
  hasShfmt,
  repoPath,
  score,
  traceHits,
  traceStartup,
  tracedName,
} from '../crap-report.mjs';
import { takeTraces } from '../crap-report/bash-coverage.mjs';

const skip = !hasShfmt() && 'shfmt is not installed (mise install)';
const work = mkdtempSync(join(tmpdir(), 'crap-bash-test-'));
after(() => rmSync(work, { recursive: true, force: true }));

/** A fixture script's rows, run with args (each a list) under the trace; by name. */
function scored(name, text, ...runs) {
  const root = join(work, name);
  const traces = join(root, 'traces');
  mkdirSync(traces, { recursive: true });
  const file = 'script.sh';
  writeFileSync(join(root, file), text);
  writeFileSync(join(root, 'startup.sh'), traceStartup(traces));
  for (const args of runs) {
    spawnSync('bash', [join(root, file), ...args], {
      env: { PATH: process.env.PATH, BASH_ENV: join(root, 'startup.sh') },
    });
  }
  const { functions, commands } = bashFunctions(bashTree(text), file);
  const coverage = bashCoverage(
    new Map([[file, commands]]),
    takeTraces(traces, [file], root),
  );
  assert.deepEqual(readdirSync(traces), [], 'the traces are deleted');
  return Object.fromEntries(score(functions, coverage).map((r) => [r.name, r]));
}

test(
  'complexity is branch points plus one: if, elif, case arms but the catch-all, loops, && and ||',
  { skip },
  () => {
    const text = `f() {
  if a; then b; elif c; then d; else e; fi
  case $x in
    one | two) g ;;
    three) h ;;
    *) i ;;
  esac
  for j in 1 2; do :; done
  while k; do :; done
  until l; do :; done
  m && n || o
  [[ -n $x && -z $y ]]
  (( x > 1 ? 1 : 0 ))
  p | q
}
`;
    const { functions } = bashFunctions(bashTree(text), 's.sh');
    // if, elif, 2 case arms, for, while, until, &&, ||, && in [[ ]], ?: = 11, plus one.
    assert.equal(
      functions.find((f) => f.name === "Bash function 'f'").complexity,
      12,
    );
    assert.equal(
      functions.find((f) => f.name === 'Bash script body').complexity,
      1,
    );
  },
);

test(
  "a function's own commands and branches leave out those of functions defined inside it",
  { skip },
  () => {
    const rows = scored(
      'nested',
      `outer() {
  inner() { [ "$1" = x ] && echo inner; }
  [ -n "$1" ] || return 1
  echo outer
}
outer go
`,
      [],
    );
    const outer = rows["Bash function 'outer'"];
    const inner = rows["Bash function 'outer.inner'"];
    assert.equal(outer.complexity, 2);
    assert.equal(inner.complexity, 2);
    // outer: [, return, echo, of which [ and echo ran; inner never ran.
    assert.equal(outer.coverage, 0.667);
    assert.equal(inner.coverage, 0);
    assert.equal(rows['Bash script body'].coverage, 1);
  },
);

test(
  'a refusal on one line counts as run only when a test made it refuse',
  { skip },
  () => {
    const text = `die() { echo "refused: $*" >&2; exit 1; }
[ "$1" = ok ] || die "not ok"
echo fine
`;
    const passed = scored('refusal-passed', text, ['ok']);
    assert.equal(
      passed['Bash script body'].coverage,
      0.667,
      '[ and echo, not die',
    );
    assert.equal(passed["Bash function 'die'"].coverage, 0);
    const both = scored('refusal-both', text, ['ok'], ['no']);
    assert.equal(both['Bash script body'].coverage, 1);
    assert.equal(both["Bash function 'die'"].coverage, 1);
  },
);

test(
  'case arms, command substitutions and commands spanning lines match their trace',
  { skip },
  () => {
    const rows = scored(
      'shapes',
      `pick() {
  case "$1" in
    a) echo first ;;
    b) echo second ;;
    *) echo other ;;
  esac
}
x="$(printf '%s' "$1" | tr a b)"
y=$(
  echo one
  echo two
)
printf '%s\\n' \\
  "$x" \\
  "$y"
echo "a
b"
pick "$1"
`,
      ['a'],
    );
    // pick: three echo commands, one ran.
    assert.equal(rows["Bash function 'pick'"].coverage, 0.333);
    assert.equal(rows["Bash function 'pick'"].complexity, 3);
    // Body: x=, printf, tr, y=, echo, echo, printf, echo, pick: all ran.
    assert.equal(rows['Bash script body'].coverage, 1);
  },
);

test(
  'a script with no functions is one row, "Bash script body"',
  { skip },
  () => {
    const rows = scored(
      'flat',
      'if [ "$1" = a ]; then echo a; fi\necho done\n',
      ['b'],
    );
    assert.deepEqual(Object.keys(rows), ['Bash script body']);
    assert.equal(rows['Bash script body'].complexity, 2);
    assert.equal(rows['Bash script body'].coverage, 0.667);
  },
);

test('from a trace line only the script, line, function and command name are kept, never a value', () => {
  const mark = '\x1fCRAP\x1f';
  const text = [
    `+${mark}/x/s.sh\x1f3\x1f\x1f token=s3cr3t-value`,
    `++${mark}/x/s.sh\x1f4\x1fget\x1f curl --data 'password=s3cr3t-value' https://example`,
    `+${mark}/x/s.sh\x1f5\x1f\x1f echo 'two`,
    `lines s3cr3t-value'`,
    'some output',
  ].join('\n');
  const hits = traceHits(text);
  assert.deepEqual(hits, [
    { path: '/x/s.sh', line: 3, fn: '', name: 'token', assign: true },
    { path: '/x/s.sh', line: 4, fn: 'get', name: 'curl', assign: false },
    { path: '/x/s.sh', line: 5, fn: '', name: 'echo', assign: false },
  ]);
  assert.doesNotMatch(JSON.stringify(hits), /s3cr3t/);
});

test("bash's quoting of a command's first word is undone", () => {
  assert.equal(firstWord("'[' -n x ']'"), '[');
  assert.equal(firstWord("$'a\\'b' c"), "a\\'b");
  assert.equal(firstWord('a\\ b c'), 'a b');
  assert.equal(tracedName('arr+=(1)'), 'arr');
  assert.equal(tracedName("v[2]='x'"), 'v');
  assert.equal(tracedName('((  a += 1  ))'), '((');
});

test('a traced path is the checkout path or where the image installs the script', () => {
  const files = ['infra/worker-os/rootfs/usr/libexec/worker-os/shell-ca'];
  const scope = [
    {
      path: 'infra/worker-os/rootfs/usr/libexec/worker-os/',
      installed: '/usr/libexec/worker-os/',
    },
  ];
  assert.equal(
    repoPath('/usr/libexec/worker-os/shell-ca', files, '/repo', scope),
    files[0],
  );
  assert.equal(repoPath(`/repo/${files[0]}`, files, '/repo', scope), files[0]);
  assert.equal(
    repoPath('/usr/libexec/worker-os/other', files, '/repo', scope),
    null,
  );
  assert.equal(repoPath('/elsewhere/shell-ca', files, '/repo', scope), null);
});

test(
  'one trace line marks one command: the right-hand side of || that never ran is not run',
  { skip },
  () => {
    const same = scored('or-same', 'f() { true || true; }\nf\n', []);
    assert.equal(same["Bash function 'f'"].coverage, 0.5);
    const anyName = scored('or-any', 'f() { true || "$never"; }\nf\n', []);
    assert.equal(anyName["Bash function 'f'"].coverage, 0.5);
  },
);

test(
  'a "$cmd" run under several names counts once: its other names do not mark a later "$cmd" or a command in $( ) as run',
  { skip },
  () => {
    const later = scored(
      'names-later',
      'f() {\n  for cmd in true false; do "$cmd"; done; return; "$never"\n}\nf\n',
      [],
    );
    // "$cmd" and return ran; "$never" did not.
    assert.equal(later["Bash function 'f'"].coverage, 0.667);
    const substituted = scored(
      'names-substituted',
      'f() {\n  for cmd in true false; do "$cmd"; done\n  return\n  x=$(true)\n  y=$(false)\n}\nf\n',
      [],
    );
    // Of "$cmd", return, x=, true, y= and false, only the first two ran.
    assert.equal(substituted["Bash function 'f'"].coverage, 0.333);
  },
);

test(
  'two same-named commands at one place count once even when both ran (a && a)',
  { skip },
  () => {
    // Both trace lines look alike (script, function, line, name), so the rule cannot tell them
    // apart and counts only the first: it errs toward lower coverage, never higher.
    const rows = scored('and-same', 'f() { true && true; }\nf\n', []);
    assert.equal(rows["Bash function 'f'"].coverage, 0.5);
  },
);

test(
  'when the trace file cannot be opened the script runs untraced and no value reaches stdout or stderr',
  { skip },
  () => {
    const root = join(work, 'no-trace-folder');
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, 'startup.sh'),
      traceStartup(join(root, 'missing')),
    );
    writeFileSync(
      join(root, 'script.sh'),
      'token=REVIEW_FAKE_TOKEN\necho "ran $((1 + 1))"\n',
    );
    const run = spawnSync('bash', [join(root, 'script.sh')], {
      env: { PATH: process.env.PATH, BASH_ENV: join(root, 'startup.sh') },
      encoding: 'utf8',
    });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, 'ran 2\n');
    assert.doesNotMatch(run.stderr, /REVIEW_FAKE_TOKEN|ran/);
  },
);
