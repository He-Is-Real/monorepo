// Workflow hygiene for a public repository: every workflow starts from no permissions and
// each job asks for what it uses; jobs that sign in to Google (directly, through a local action
// or through a local reusable workflow) ask for an OIDC token themselves; pull_request_target
// (fork code with this repository's secrets) is never a trigger.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const dir = join(repo, '.github/workflows');
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
const load = (path) => parse(readFileSync(path, 'utf8'));
const workflows = Object.fromEntries(files.map((f) => [f, load(join(dir, f))]));

const AUTH = 'google-github-actions/auth@';

// Does a `uses:` reference sign in to Google, following local actions and reusable workflows?
const signsIn = (uses, seen = new Set()) => {
  if (typeof uses !== 'string') return false;
  if (uses.startsWith(AUTH)) return true;
  if (!uses.startsWith('./') || seen.has(uses)) return false;
  seen.add(uses);
  const path = join(repo, uses.split('@')[0]);
  if (/\.ya?ml$/.test(path)) {
    const jobs = Object.values(load(path).jobs ?? {});
    return jobs.some((job) => jobSignsIn(job, seen));
  }
  const action = ['action.yml', 'action.yaml']
    .map((f) => join(path, f))
    .find(existsSync);
  if (!action) return false;
  return (load(action).runs?.steps ?? []).some((step) =>
    signsIn(step.uses, seen),
  );
};
const jobSignsIn = (job, seen = new Set()) =>
  signsIn(job.uses, seen) ||
  (job.steps ?? []).some((step) => signsIn(step.uses, seen));

const triggers = (on) =>
  typeof on === 'string'
    ? [on]
    : Array.isArray(on)
      ? on
      : Object.keys(on ?? {});

test('there are workflows to check', () => {
  assert.ok(files.length > 0);
});

for (const [file, workflow] of Object.entries(workflows)) {
  test(`${file}: top-level permissions are {}`, () => {
    assert.ok('permissions' in workflow, 'no top-level permissions');
    assert.deepEqual(workflow.permissions, {});
  });

  test(`${file}: no pull_request_target`, () => {
    assert.ok(!triggers(workflow.on).includes('pull_request_target'));
  });

  for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
    if (!jobSignsIn(job)) continue;
    test(`${file}: job ${name} signs in to Google, so asks for id-token: write`, () => {
      assert.equal(job.permissions?.['id-token'], 'write');
    });
  }
}

// Dev's staff test accounts (apps/dev-seed/src/app/staff.ts): whoever knows an address can sign in
// as it, and this repository's logs and artifacts are public.
test('dev-behavioural-tests.yml: masks both staff test addresses before the tests, and uploads nothing', () => {
  const { jobs } = workflows['dev-behavioural-tests.yml'];
  const { steps } = jobs.test;
  const secrets = [
    ...readFileSync(
      join(repo, 'apps/dev-seed/src/app/staff.ts'),
      'utf8',
    ).matchAll(/'(test-\w+-email)'/g),
  ].map(([, name]) => name);
  assert.equal(secrets.length, 2);
  const mask = steps.findIndex((s) => s.run?.includes('::add-mask::'));
  const tests = steps.findIndex((s) => s.run?.includes('dev-seed:behavioural'));
  assert.ok(mask >= 0 && mask < tests, 'masked before the tests run');
  for (const name of secrets) assert.ok(steps[mask].run.includes(name), name);
  for (const { uses = '' } of Object.values(jobs).flatMap((j) => j.steps))
    assert.doesNotMatch(uses, /upload/);
});

// Worker OS and the OpenTofu plan run when a script they run changes: every tools/scripts file
// in a `run:` step, and every script those source (`. "$(dirname …)/x.sh"`), matches their
// pull_request paths. Otherwise a change to that script alone skips the disk-file builds or the
// plan (#464: tofu-plan.yml ran tools/scripts/image-services.sh outside its filter).
const globRegExp = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '\0')
      .replace(/\*/g, '[^/]*')
      .replace(/\0/g, '.*')}$`,
  );
const sourced = (script, seen = new Set()) => {
  if (seen.has(script) || !existsSync(join(repo, script))) return seen;
  seen.add(script);
  const text = readFileSync(join(repo, script), 'utf8');
  for (const [, name] of text.matchAll(
    /^\s*(?:\.|source)\s+"\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/([\w.-]+)"/gm,
  ))
    sourced(join(script, '..', name), seen);
  return seen;
};

for (const file of ['worker-os.yml', 'tofu-plan.yml']) {
  const workflow = workflows[file];
  const paths = workflow.on.pull_request.paths;
  const run = Object.values(workflow.jobs ?? {})
    .flatMap((job) => job.steps ?? [])
    .map((step) => step.run ?? '')
    .join('\n');
  const scripts = new Set();
  for (const [script] of run.matchAll(/tools\/scripts\/[\w./-]+\.(?:sh|mjs)/g))
    for (const s of sourced(script)) scripts.add(s);
  for (const script of scripts) {
    test(`${file}: its path filter covers ${script}, which it runs`, () => {
      assert.ok(
        paths.some((glob) => globRegExp(glob).test(script)),
        `${script} is not in on.pull_request.paths`,
      );
    });
  }
}

// image-services.sh reads its list from image-services.txt, and the images root reads that file
// too: a change to the list alone must still plan images (#464).
test('tofu-plan.yml: its path filter covers tools/scripts/image-services.txt', () => {
  const paths = workflows['tofu-plan.yml'].on.pull_request.paths;
  assert.ok(
    paths.some((glob) =>
      globRegExp(glob).test('tools/scripts/image-services.txt'),
    ),
  );
});

// A job that can run past a skipped one doesn't carry that on: GitHub skips every job after it
// whose own `if` has no status function, and the run still shows green. A merge that changed only
// the worker's operating system skipped the release this way, so no machine followed the new
// image. A job that really wants every job before it to have succeeded says so with `success()`.
const statusFunctions = (job) =>
  [
    ...String(job.if ?? '').matchAll(
      /\b(always|cancelled|failure|success)\s*\(\s*\)/g,
    ),
  ].map(([, name]) => name);
const needs = (job) => [job.needs ?? []].flat();
/** → [job, the jobs it needs that can run past a skipped one] for each job that doesn't say. */
const skippedUnawares = (jobs) =>
  Object.entries(jobs)
    .filter(([, job]) => statusFunctions(job).length === 0)
    .map(([name, job]) => [
      name,
      needs(job).filter(
        (n) =>
          needs(jobs[n]).length > 0 &&
          statusFunctions(jobs[n]).some((f) => f !== 'success'),
      ),
    ])
    .filter(([, past]) => past.length > 0);

for (const [file, { jobs = {} }] of Object.entries(workflows)) {
  test(`${file}: no job is skipped unawares because one further back was`, () => {
    assert.deepEqual(
      skippedUnawares(jobs),
      [],
      'give each job an if with !cancelled() and the results it needs, or success()',
    );
  });
}

test('the check for jobs skipped unawares: what it flags and what it leaves', () => {
  const after = (b, c) => ({
    a: { if: 'github.event_name == 1' },
    b: { needs: 'a', if: b },
    c: { needs: ['b'], if: c },
  });
  for (const b of ['always()', '${{ !cancelled() }}', '! failure()'])
    assert.deepEqual(skippedUnawares(after(b)), [['c', ['b']]], b);
  for (const c of ['failure()', '! cancelled()', 'always()', 'success()'])
    assert.deepEqual(skippedUnawares(after('always()', c)), [], c);
  // b itself is skipped with a, or nothing comes before b that could be.
  assert.deepEqual(skippedUnawares(after(undefined)), []);
  assert.deepEqual(
    skippedUnawares({ b: { if: 'always()' }, c: { needs: 'b' } }),
    [],
  );
});
