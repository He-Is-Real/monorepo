// Workflow hygiene for a public repository: every workflow starts from no permissions and
// each job asks for what it uses; jobs that sign in to Google (directly, through a local action
// or through a local reusable workflow) ask for an OIDC token themselves; pull_request_target
// (fork code with this repository's secrets) is never a trigger.
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { tempFolder } from './temp-folder.mjs';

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

// No workflow needs the run's token for git: the repository is public, and every other use passes it
// to its own step.
// A local action can live in any folder, and GitHub ignores case in an action's owner and name.
const actions = Object.fromEntries(
  execFileSync('git', ['ls-files', 'action.y*ml', '**/action.y*ml'], {
    cwd: repo,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
    .map((f) => [f, load(join(repo, f))]),
);
test('every checkout in every workflow and local action keeps its token off disk', () => {
  assert.ok(Object.keys(actions).length > 0);
  let checkouts = 0;
  for (const [file, { jobs, runs }] of Object.entries({
    ...workflows,
    ...actions,
  })) {
    for (const [name, { steps }] of Object.entries(jobs ?? { runs })) {
      for (const { uses, with: inputs } of steps ?? []) {
        if (!/^actions\/checkout@/i.test(uses ?? '')) continue;
        checkouts++;
        assert.equal(
          inputs?.['persist-credentials'],
          false,
          `${file}: ${name}: a checkout without persist-credentials: false`,
        );
      }
    }
  }
  assert.ok(checkouts > 0);
});

// Another site's bad moment must not fail a run (#354): each download runs here as its step writes it,
// but from a local server whose first answer is 504 and whose second breaks off half-way.
const downloads = Object.entries(workflows).flatMap(([file, { env, jobs }]) =>
  Object.entries(jobs ?? {}).flatMap(([name, { steps }]) =>
    (steps ?? [])
      .flatMap(({ run }) => (run ?? '').match(/^\s*curl .*$/gm) ?? [])
      .map((line) => ({ file, name, env, line: line.trim() })),
  ),
);
test('every download in a workflow tries again after a 504 and a reply that breaks off', async () => {
  assert.ok(downloads.length > 0);
  await Promise.all(
    downloads.map(async ({ file, name, env, line }) => {
      let tries = 0;
      const server = createServer((_req, res) => {
        tries++;
        if (tries === 1) res.writeHead(504).end('bad gateway page');
        else if (tries === 2)
          res
            .writeHead(200, { 'content-length': 1000 })
            .write('half of a tool', () => res.destroy());
        else res.end('the tool');
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      const local = line.replace(
        /"?https:\/\/[^\s"]+"?/,
        `http://127.0.0.1:${server.address().port}/`,
      );
      const [, saved] = line.match(/-fsSLo "\$RUNNER_TEMP\/([^"]+)"/) ?? [];
      const temp = tempFolder('download-');
      mkdirSync(join(temp, 'bin'));
      try {
        assert.ok(saved && local !== line, 'not written like the others');
        await promisify(execFile)('bash', ['-c', local], {
          env: { PATH: process.env.PATH, RUNNER_TEMP: temp, ...env },
        });
        assert.equal(readFileSync(join(temp, saved), 'utf8'), 'the tool');
      } catch (error) {
        assert.fail(`${file}: ${name}: ${line}\n${error.message}`);
      } finally {
        server.close();
      }
    }),
  );
});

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

// "Reset dev data" chooses between the repository's stories and the private ones; every deploy's tests
// need the repository's. The action's step runs here with a stand-in for gcloud.
describe('resetting dev to a dataset', () => {
  const { runs, inputs } = load(
    join(repo, '.github/actions/dev-seed/action.yml'),
  );
  const step = runs.steps.find((s) => s.run?.includes('gcloud'));
  const reset = (dataset, exit = 0) => {
    const temp = tempFolder('dev-seed-');
    const at = (name) => join(temp, name);
    writeFileSync(
      at('gcloud'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "$RUNNER_TEMP/args"\necho dev-seed-abc\nexit ${exit}\n`,
      { mode: 0o755 },
    );
    const { status } = spawnSync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run],
      {
        env: {
          PATH: `${temp}:${process.env.PATH}`,
          RUNNER_TEMP: temp,
          GITHUB_STEP_SUMMARY: at('summary'),
          DATASET: dataset,
        },
      },
    );
    const read = (name) =>
      existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '';
    return { status, args: read('args').split('\n'), summary: read('summary') };
  };

  test('"Reset dev data" offers the two datasets, the repository\'s first, and passes the choice on', () => {
    const { on, jobs } = workflows['reset-dev-data.yml'];
    assert.deepEqual(on.workflow_dispatch.inputs.dataset.options, [
      'repo',
      'private',
    ]);
    assert.equal(on.workflow_dispatch.inputs.dataset.type, 'choice');
    assert.equal(on.workflow_dispatch.inputs.dataset.default, 'repo');
    const use = jobs.reset.steps.find((s) => s.uses?.endsWith('/dev-seed'));
    assert.equal(use.with.dataset, '${{ inputs.dataset }}');
    assert.equal(step.env.DATASET, '${{ inputs.dataset }}');
  });

  test('"Dev behavioural tests" always reset to the repository\'s stories', () => {
    const { on, jobs } = workflows['dev-behavioural-tests.yml'];
    assert.equal(on.workflow_dispatch, null);
    const use = jobs.reset.steps.find((s) => s.uses?.endsWith('/dev-seed'));
    assert.equal(use.with, undefined);
    assert.equal(inputs.dataset.default, 'repo');
  });

  for (const dataset of ['repo', 'private']) {
    test(`${dataset}: the Job runs with it, and the summary says so`, () => {
      const { status, args, summary } = reset(dataset);
      assert.equal(status, 0);
      const flag = args.indexOf('--update-env-vars');
      assert.equal(args[flag + 1], `DEV_SEED_DATASET=${dataset}`);
      assert.match(summary, /dev-seed execution `dev-seed-abc`/);
      assert.ok(summary.includes(` applied the \`${dataset}\` dataset`));
    });
  }

  test('a failed run fails the step, and its summary does not say the dataset was applied', () => {
    const { status, summary } = reset('private', 1);
    assert.equal(status, 1);
    assert.doesNotMatch(summary, / applied the/);
  });

  test('any other value starts nothing', () => {
    for (const dataset of ['', 'repo,SURREAL_URL=ws://elsewhere']) {
      const { status, args } = reset(dataset);
      assert.equal(status, 1);
      assert.deepEqual(args, ['']);
    }
  });
});

// Worker OS, the OpenTofu plan and the Prowler install check run when a script they run changes: every tools/scripts file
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

// worker-os.yml starts on every pull request (its check is required, below), so its list is the push's,
// which worker-os-changed.sh applies to pull requests too.
for (const file of ['worker-os.yml', 'tofu-plan.yml', 'cloud-posture.yml']) {
  const workflow = workflows[file];
  const paths = (workflow.on.pull_request ?? workflow.on.push).paths;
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
        `${script} is not in the workflow's paths`,
      );
    });
  }
}

// The worker's software can't merge until it builds: ruleset protect-main requires the check
// "worker-os". So it must report on every pull request, pass only when the builds passed or had
// nothing to build, and fail on anything else.
describe('worker-os.yml: the required check worker-os', () => {
  const { on, jobs } = workflows['worker-os.yml'];
  const gate = jobs['worker-os'];

  test('every pull request starts the workflow, with no filter that could leave the check waiting', () => {
    assert.ok('pull_request' in on);
    assert.equal(on.pull_request, null);
  });

  test('it runs after every pull request job, whatever their result, and asks for no permissions', () => {
    assert.match(
      gate.if,
      /^always\(\) && github\.event_name == 'pull_request'$/,
    );
    assert.deepEqual(gate.permissions, {});
    assert.equal(gate.name, undefined, 'its check is named after the job id');
    // A job runs only on a push when its own if says so, or when every job it needs does.
    const pushOnly = (name) => {
      const job = jobs[name];
      if (/github\.event_name == 'push'/.test(String(job.if ?? '')))
        return true;
      const before = needs(job);
      return before.length > 0 && before.every(pushOnly);
    };
    const prJobs = Object.keys(jobs).filter(
      (name) => name !== 'worker-os' && !pushOnly(name),
    );
    assert.deepEqual([...gate.needs].sort(), prJobs.sort());
  });

  test('no other job in any workflow has its name', () => {
    for (const [file, w] of Object.entries(workflows))
      for (const [id, job] of Object.entries(w.jobs ?? {}))
        if (!(file === 'worker-os.yml' && id === 'worker-os'))
          assert.notEqual(job.name ?? id, 'worker-os', `${file}: ${id}`);
  });

  const passes = (changes, changed, build) =>
    spawnSync('bash', ['-e', '-c', gate.steps[0].run], {
      env: { ...process.env, CHANGES: changes, CHANGED: changed, BUILD: build },
    }).status === 0;

  test('it passes when the builds passed, or when nothing they build changed', () => {
    assert.ok(passes('success', 'true', 'success'));
    assert.ok(passes('success', 'false', 'skipped'));
  });

  test('it fails on a failed, cancelled or skipped build, or when it cannot tell', () => {
    for (const build of ['failure', 'cancelled', 'skipped', ''])
      assert.ok(!passes('success', 'true', build), `build ${build}`);
    for (const changes of ['failure', 'cancelled', 'skipped'])
      for (const changed of ['', 'true', 'false'])
        assert.ok(
          !passes(changes, changed, 'skipped'),
          `${changes} ${changed}`,
        );
    assert.ok(!passes('success', '', 'skipped'), 'no answer');
    assert.ok(
      !passes('success', 'false', 'failure'),
      'a build that ran anyway',
    );
  });

  test('worker-os-changed.sh watches the same files as the push to main', () => {
    const script = readFileSync(
      join(repo, 'tools/scripts/worker-os-changed.sh'),
      'utf8',
    );
    const list = script.match(/^watched=\(\n([\s\S]*?)^\)$/m)[1];
    const watched = [...list.matchAll(/^\s+'([^']+)'$/gm)].map(([, p]) => p);
    assert.deepEqual(watched, on.push.paths);
  });
});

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

// The security scan (SCN-2, security-scan.yml): never blocks a merge or the deploy, signs in to
// nothing, installs its scanners by version and checksum (never Trivy's own action, whose tags
// were pointed at malicious code in March 2026) and runs on every change to what it scans.
describe('security-scan.yml', () => {
  const file = 'security-scan.yml';
  const workflow = workflows[file];
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);

  test('nothing waits for it: not ci.yml, nor the deploy', () => {
    for (const other of ['ci.yml', 'images.yml', 'tofu-apply.yml'])
      assert.doesNotMatch(
        readFileSync(join(dir, other), 'utf8'),
        /security-scan|Security scan/,
        other,
      );
    assert.doesNotMatch(
      readFileSync(join(repo, 'tools/scripts/gh-wait-run.sh'), 'utf8'),
      /security-scan|Security scan/,
    );
  });

  test('its jobs read the repository and write results, nothing more, and never sign in', () => {
    const allowed = { contents: 'read', 'security-events': 'write' };
    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.ok(!jobSignsIn(job), name);
      for (const [scope, level] of Object.entries(job.permissions ?? {}))
        assert.equal(allowed[scope], level, `${name}: ${scope}: ${level}`);
    }
  });

  test('it uses no Trivy action', () => {
    for (const { uses = '' } of steps)
      assert.doesNotMatch(uses, /aquasecurity/i);
  });

  test('each scanner is downloaded by its pinned version and checked against its checksum before it runs', () => {
    const renovate = readFileSync(join(repo, '.github/renovate.json5'), 'utf8');
    for (const tool of ['TRIVY', 'ZIZMOR']) {
      assert.match(String(workflow.env[`${tool}_VERSION`]), /^\d+\.\d+\.\d+$/);
      assert.match(workflow.env[`${tool}_SHA256`], /^[0-9a-f]{64}$/);
      assert.ok(renovate.includes(`${tool}_VERSION: (?<currentValue>`), tool);
      const installs = steps.filter((s) =>
        s.run?.includes(`\${${tool}_VERSION}`),
      );
      assert.ok(installs.length > 0, tool);
      for (const { run } of installs) {
        const download = run.indexOf('curl -fsSLo');
        const verify = run.indexOf(`"$${tool}_SHA256  `);
        assert.ok(download >= 0 && verify > download, tool);
        assert.match(run.slice(verify), /\| sha256sum -c -/);
        assert.ok(
          run.indexOf('tar ') > verify,
          `${tool}: unpacked only after the check`,
        );
      }
    }
  });

  test('every scan writes to a file, and its result is checked before it is uploaded', () => {
    const scans = steps.filter((s) => /\b(trivy|zizmor) /.test(s.run ?? ''));
    assert.ok(scans.length >= 3);
    for (const { run } of scans) {
      assert.match(run, /--output "\$RUNNER_TEMP|> "\$RUNNER_TEMP/);
      assert.match(run, /tools\/scripts\/sarif-check\.sh/);
    }
    const uploads = steps.filter((s) =>
      s.uses?.startsWith('github/codeql-action/upload-sarif@'),
    );
    assert.equal(uploads.length, 3);
    assert.equal(new Set(uploads.map((u) => u.with.category)).size, 3);
  });

  test('the image scan uploads only what trivy-keep.sh kept: findings with a fix, and attacked ones', () => {
    const { run } = workflow.jobs.image.steps.find((s) =>
      s.run?.includes('trivy image'),
    );
    const kept = run.indexOf('tools/scripts/trivy-keep.sh');
    assert.ok(kept > run.indexOf('trivy image'));
    assert.ok(run.indexOf('known_exploited_vulnerabilities.json') < kept);
    assert.match(run.slice(run.indexOf('trivy convert')), /kept\.json/);
  });

  test('a pull request that changes any image, infrastructure or workflow file runs it', () => {
    const paths = workflow.on.pull_request.paths.map(globRegExp);
    const tracked = execFileSync('git', ['ls-files'], {
      cwd: repo,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((f) =>
        /(^|\/)(Containerfile|[^/]*\.(Dockerfile|Containerfile))$|^infra\/|^\.github\/(workflows|actions)\//.test(
          f,
        ),
      );
    assert.ok(tracked.length > 0);
    for (const f of tracked)
      assert.ok(
        paths.some((p) => p.test(f)),
        f,
      );
    for (const config of [
      '.trivyignore.yaml',
      '.github/zizmor.yml',
      'tools/trivy/registries.yaml',
    ])
      assert.ok(
        paths.some((p) => p.test(config)),
        config,
      );
  });

  test('the configuration scan reads the applied Kubernetes overlay as rendered, and fails when it left a file out', () => {
    const { run } = workflow.jobs.config.steps.find((s) =>
      s.run?.includes('trivy config'),
    );
    const render = run.indexOf(
      'kubectl kustomize infra/k8s/surrealdb/overlays/gke-dev',
    );
    const scan = run.indexOf('trivy config');
    assert.ok(render >= 0 && render < scan, 'renders before it scans');
    const command = run.slice(scan, run.indexOf('\n', scan));
    assert.match(command, /--skip-dirs infra\/k8s\b/);
    assert.match(command, /--config-data tools\/trivy\b/);
    // Without --quiet Trivy logs a file it could not parse; the log goes to a file, never the job's.
    assert.doesNotMatch(command, /--quiet/);
    assert.match(command, /2> "\$RUNNER_TEMP\/trivy\.log"/);
    const read = run.indexOf('tools/scripts/trivy-read-check.sh');
    assert.ok(read > scan && read < run.indexOf('trivy convert'));
    assert.match(run.slice(read), /"\$RUNNER_TEMP\/trivy\.log"/);
  });

  // The Artifact Registry images are scanned through their base image alone: the last FROM of
  // each tools/docker/*.Dockerfile (security-scan.yml, images job). So each listed service must be
  // built from one of those files, and its final stage may add only our build output, never a
  // package.
  const finalStageProblems = (text) => {
    const lines = text
      .replace(/\\\n/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    const froms = lines.flatMap((l, i) => (/^FROM\s/i.test(l) ? [i] : []));
    if (froms.length === 0) return ['no FROM'];
    const stages = new Set(
      froms
        .slice(0, -1)
        .map((i) => lines[i].match(/\sAS\s+(\S+)$/i)?.[1]?.toLowerCase())
        .filter(Boolean),
    );
    const setUp = /^(WORKDIR|ENV|ARG|USER|CMD|ENTRYPOINT|LABEL|EXPOSE)$/i;
    return lines.slice(froms.at(-1) + 1).filter((l) => {
      const [instruction, ...args] = l.split(/\s+/);
      if (setUp.test(instruction)) return false;
      if (!/^COPY$/i.test(instruction)) return true;
      const flags = args.filter((a) => a.startsWith('--'));
      const sources = args.filter((a) => !a.startsWith('--')).slice(0, -1);
      if (flags.some((f) => !/^--(from|chown|chmod|link)(=|$)/i.test(f)))
        return true;
      if (sources.length === 0 || sources[0].startsWith('[')) return true;
      const from = flags
        .find((f) => /^--from=/i.test(f))
        ?.slice(7)
        .toLowerCase();
      // The build context is the service's own pruned build output (apps/<name>/dist); an
      // earlier stage gives only what it built under /app (deps: node_modules from our lock file).
      if (from === undefined)
        return sources.some(
          (s) => s.startsWith('/') || s.includes('..') || s.includes('://'),
        );
      return !stages.has(from) || sources.some((s) => !s.startsWith('/app/'));
    });
  };

  test('the final-stage check flags anything that could add a package', () => {
    const base =
      'FROM node AS deps\nRUN make\nFROM gcr.io/distroless/x\nWORKDIR /app\n';
    for (const ok of [
      'COPY --from=deps /app/node_modules ./node_modules',
      'COPY *.js ./',
      'COPY --chown=1:1 apps ./apps',
      'USER nonroot',
    ])
      assert.deepEqual(finalStageProblems(base + ok), [], ok);
    for (const bad of [
      'RUN apt-get install -y curl',
      'ADD https://example.com/x.deb /x.deb',
      'COPY --from=debian:13 /usr/lib/x /usr/lib/x',
      'COPY --from=deps /usr/lib/x /usr/lib/x',
      'COPY /etc/passwd /etc/passwd',
      'COPY ["a", "b"]',
      'COPY --parents a b',
    ])
      assert.deepEqual(finalStageProblems(base + bad), [bad], bad);
  });

  test('each image service is built from a tools/docker file whose final stage adds only our build output', () => {
    const services = readFileSync(
      join(repo, 'tools/scripts/image-services.txt'),
      'utf8',
    )
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    assert.ok(services.length > 0);
    for (const service of services) {
      const targets = JSON.parse(
        readFileSync(join(repo, 'apps', service, 'package.json'), 'utf8'),
      ).nx.targets;
      const commands = Object.values(targets).flatMap((t) =>
        [t.options?.command, ...(t.options?.commands ?? [])].filter(Boolean),
      );
      // What `docker build` reads: the Dockerfile copied into dist, the folder it builds.
      const copied = commands.flatMap((c) =>
        [...c.matchAll(/\bcp\s+(\S+)\s+(\S*)\bdist\/Dockerfile\b/g)].map((m) =>
          m[1].replace(/^(\.\.\/)+/, ''),
        ),
      );
      assert.equal(
        copied.length,
        1,
        `${service}: one Dockerfile copied into dist`,
      );
      assert.match(copied[0], /^tools\/docker\/[\w.-]+\.Dockerfile$/, service);
      assert.match(
        targets.container.options.command,
        new RegExp(`^docker build -t \\S+ apps/${service}/dist$`),
        service,
      );
      const problems = finalStageProblems(
        readFileSync(join(repo, copied[0]), 'utf8'),
      );
      assert.deepEqual(problems, [], `${service} (${copied[0]})`);
    }
  });

  // An accepted finding covers one Dockerfile (an image) in .trivyignore.yaml, or one OpenTofu
  // resource by an inline comment above it, so a new case elsewhere is still reported.
  test('every accepted Trivy finding gives its reason and covers one file or one resource', () => {
    const { misconfigurations } = load(join(repo, '.trivyignore.yaml'));
    for (const { id, paths, statement } of misconfigurations ?? []) {
      assert.match(id, /^[A-Z]+-\d{4}$/);
      assert.ok(statement?.length > 10, id);
      assert.equal(paths?.length, 1, `${id}: limited to one named file`);
      for (const path of paths) {
        assert.doesNotMatch(path, /[*?[{]/, `${id}: ${path} is one file`);
        assert.ok(existsSync(join(repo, path)), `${id}: ${path}`);
      }
    }
    const tofu = execFileSync('git', ['ls-files', '*.tf'], {
      cwd: repo,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    let inline = 0;
    for (const f of tofu) {
      const lines = readFileSync(join(repo, f), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('trivy:ignore:')) return;
        inline++;
        assert.match(line, /^#trivy:ignore:[A-Z]+-\d{4}$/, `${f}:${i + 1}`);
        assert.match(
          lines[i - 1] ?? '',
          /^# .{10,}/,
          `${f}:${i + 1}: reason above`,
        );
        assert.match(
          lines[i + 1] ?? '',
          /^resource "/,
          `${f}:${i + 1}: one resource`,
        );
      });
    }
    assert.ok(inline > 0);
  });

  // Runs on main overlap. The action's default lookup can return a newer commit that finished first,
  // and `nx affected` then sees no change and tests nothing.
  test('ci.yml compares each commit on main with an earlier one', () => {
    const lookups = Object.values(workflows['ci.yml'].jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith('nrwl/nx-set-shas@'));
    assert.ok(lookups.length > 0);
    for (const step of lookups)
      assert.equal(step.with?.['lookup-strategy'], 'per-commit');
  });

  // An accepted zizmor finding is a file and line; the line must still hold what was accepted.
  test('every accepted zizmor finding still points at what it accepted', () => {
    const expected = {
      'dangerous-triggers': /^\s*workflow_run:/,
      'template-injection': /\$\{\{\s*(matrix|strategy)\./,
    };
    const { rules } = load(join(repo, '.github/zizmor.yml'));
    for (const [rule, { ignore }] of Object.entries(rules)) {
      assert.ok(expected[rule], `no expectation for ${rule}`);
      for (const entry of ignore) {
        const [name, line] = entry.split(':');
        const text = readFileSync(join(dir, name), 'utf8').split('\n')[
          Number(line) - 1
        ];
        assert.match(text ?? '', expected[rule], entry);
      }
    }
  });
});

// The weekly Prowler check (SCN-4): this repository's logs and artifacts are public, so its findings
// go only to the private results bucket. Only main signs in, as ci-posture-scan, and only after
// Prowler is installed, so no package's build runs with Google credentials. Pull requests install
// and check without signing in.
test('cloud-posture.yml: scans only on main, signs in after installing, and uploads nothing public', () => {
  const { jobs } = workflows['cloud-posture.yml'];
  assert.match(jobs.scan.if, /github\.ref == 'refs\/heads\/main'/);
  assert.match(jobs.scan.if, /github\.event_name != 'pull_request'/);
  const steps = jobs.scan.steps;
  const install = steps.findIndex((s) =>
    /cloud-posture\.sh install/.test(s.run ?? ''),
  );
  const auth = steps.findIndex((s) => s.uses?.startsWith(AUTH));
  const scan = steps.findIndex((s) =>
    /cloud-posture\.sh scan/.test(s.run ?? ''),
  );
  assert.ok(
    install >= 0 && install < auth && auth < scan,
    'install, then sign in, then scan',
  );
  assert.equal(
    steps[auth].with.service_account,
    'ci-posture-scan@heisreal-dev.iam.gserviceaccount.com',
  );
  for (const job of Object.values(jobs))
    for (const { uses = '' } of job.steps) assert.doesNotMatch(uses, /upload/);
  assert.equal(jobSignsIn(jobs.install), false);
  assert.equal(jobs.install.if, "github.event_name == 'pull_request'");
});
