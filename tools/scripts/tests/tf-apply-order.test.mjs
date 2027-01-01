// tofu-apply.yml, wave 1: gcp applies only after bunny (Codex, #117). The bunny root grants
// gcp's services access to keys they read at start-up (api-user's link-signing keys), so a gcp
// apply that starts a revision needing a new grant must wait for it. This evaluates the real
// `if:` of apply-gcp for each way the bunny side can end. Also: one run per merge, and no apply
// unless the merge's CI passed on main (pipeline speed review).
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../.github/workflows/tofu-apply.yml', import.meta.url),
    ),
    'utf8',
  ),
);
const job = workflow.jobs['apply-gcp'];
const images = parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../.github/workflows/images.yml', import.meta.url),
    ),
    'utf8',
  ),
);

/**
 * A GitHub Actions `if:` over `needs` only, evaluated in JavaScript: `always()` is true, values
 * come from `needs`, and every operator it uses (==, &&, ||, parentheses, '…') maps directly.
 */
function evaluate(expression, needs) {
  const allowed = /^[\s\w.()'=!&|:-]*$/; // ':' only inside 'blocked: …' strings
  assert.match(expression, allowed, 'unexpected syntax in the condition');
  const js = expression
    .replace(/always\(\)/g, 'true')
    .replace(
      /needs\.([\w-]+)\.(result|outputs\.([\w-]+))/g,
      (_, job, __, output) =>
        JSON.stringify(
          (output ? needs[job]?.outputs?.[output] : needs[job]?.result) ?? '',
        ),
    )
    .replace(/==/g, '===');
  return Function(`"use strict"; return (${js});`)();
}

const gcpReady = {
  target: { result: 'success' },
  ci: { result: 'success' },
  'plan-gcp': { result: 'success', outputs: { changes: 'true' } },
  'go-1': { result: 'success', outputs: { go: 'true' } },
};
const bunny = (plan, changes, apply) => ({
  ...gcpReady,
  'plan-bunny': { result: plan, outputs: { changes } },
  'apply-bunny': { result: apply },
});

test('apply-gcp waits for apply-bunny', () => {
  for (const need of ['plan-bunny', 'apply-bunny'])
    assert.ok(job.needs.includes(need), `apply-gcp must need ${need}`);
});

test('gcp applies once bunny applied, or had nothing to change', () => {
  assert.equal(evaluate(job.if, bunny('success', 'true', 'success')), true);
  assert.equal(evaluate(job.if, bunny('success', 'false', 'skipped')), true);
});

test('a failed or cancelled bunny plan or apply holds gcp back', () => {
  for (const [plan, changes, apply] of [
    ['success', 'true', 'failure'],
    ['success', 'true', 'cancelled'],
    ['failure', '', 'skipped'],
    ['cancelled', '', 'skipped'],
  ])
    assert.equal(
      evaluate(job.if, bunny(plan, changes, apply)),
      false,
      `bunny plan ${plan}, apply ${apply}`,
    );
});

test('gcp still needs its own changes and go-1 saying go', () => {
  const ok = bunny('success', 'false', 'skipped');
  for (const broken of [
    { 'plan-gcp': { result: 'success', outputs: { changes: 'false' } } },
    { 'plan-gcp': { result: 'failure', outputs: {} } },
    { 'go-1': { result: 'success', outputs: { go: 'false' } } },
    { 'go-1': { result: 'skipped', outputs: {} } },
  ])
    assert.equal(evaluate(job.if, { ...ok, ...broken }), false);
});

test('one run per merge: Release Images on every push to main starts the deploy', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), [
    'workflow_dispatch',
    'workflow_run',
  ]);
  assert.deepEqual(workflow.on.workflow_run, {
    workflows: ['Release Images'],
    types: ['completed'],
    branches: ['main'],
  });
  // No paths filter on Release Images: every merge must reach a deploy run.
  assert.deepEqual(Object.keys(images.on), ['push']);
  assert.deepEqual(images.on.push, { branches: ['main'] });
});

// Each apply job with everything else ready to apply.
const ready = {
  'apply-gcp': bunny('success', 'false', 'skipped'),
  'apply-bunny': {
    'plan-bunny': { result: 'success', outputs: { changes: 'true' } },
    'go-1': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-stripe': {
    'plan-stripe': { result: 'success', outputs: { changes: 'true' } },
    'go-1': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-axiom': {
    'plan-axiom': { result: 'success', outputs: { changes: 'true' } },
    'go-1': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-openrouter': {
    'plan-openrouter': { result: 'success', outputs: { changes: 'true' } },
    'go-1': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-cluster': {
    'plan-cluster': { result: 'success', outputs: { changes: 'true' } },
    'go-2': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-images': {
    'plan-images': { result: 'success', outputs: { changes: 'true' } },
    'go-2': { result: 'success', outputs: { go: 'true' } },
  },
  'apply-cloudflare': {
    'plan-cloudflare': { result: 'success', outputs: { changes: 'true' } },
    'go-2': { result: 'success', outputs: { go: 'true' } },
  },
};

test('every apply job is listed here', () => {
  assert.deepEqual(
    Object.keys(workflow.jobs)
      .filter((name) => name.startsWith('apply-'))
      .sort(),
    Object.keys(ready).sort(),
  );
});

test('nothing applies unless CI passed on main for the target', () => {
  for (const [name, needs] of Object.entries(ready)) {
    const apply = workflow.jobs[name];
    assert.ok(apply.needs.includes('ci'), `${name} must need ci`);
    assert.equal(
      evaluate(apply.if, { ...needs, ci: { result: 'success' } }),
      true,
      `${name} with CI green`,
    );
    for (const ci of ['failure', 'cancelled', 'skipped', ''])
      assert.equal(
        evaluate(apply.if, { ...needs, ci: { result: ci } }),
        false,
        `${name} with CI ${ci || 'missing'}`,
      );
  }
});

test("a failed CI blocks wave 1's stages, and so wave 2 and the behavioural tests", () => {
  for (const root of ['gcp', 'bunny', 'stripe', 'axiom', 'openrouter']) {
    const stage = workflow.jobs[`stage-${root}`];
    assert.ok(stage.needs.includes('ci'), `stage-${root} must need ci`);
    const prev = stage.steps.find((s) => s.id === 'stage').env.PREV;
    const value = (ci) =>
      evaluate(prev.replace(/^\$\{\{\s*|\s*\}\}$/g, ''), {
        target: { result: 'success' },
        ci: { result: ci },
      });
    assert.equal(value('success'), 'ok', `stage-${root}`);
    assert.notEqual(value('failure'), 'ok', `stage-${root}`);
  }
});

// Joel, 2026-11-27: dev applies run on their own after merge; an apply to production
// needs one manual approval. This workflow deploys dev only, so it has no approval stop.
const wave1 = ({
  gcp = 'false',
  bunny = 'false',
  stripe = 'false',
  axiom = 'false',
  openrouter = 'false',
} = {}) => ({
  target: { result: 'success' },
  'plan-gcp': { result: 'success', outputs: { changes: gcp } },
  'plan-bunny': { result: 'success', outputs: { changes: bunny } },
  'plan-stripe': { result: 'success', outputs: { changes: stripe } },
  'plan-axiom': { result: 'success', outputs: { changes: axiom } },
  'plan-openrouter': { result: 'success', outputs: { changes: openrouter } },
});
const go1 = workflow.jobs['go-1'];

test('any change in wave 1 goes to go-1; no change skips it', () => {
  assert.equal(evaluate(go1.if, wave1()), false);
  for (const root of ['gcp', 'bunny', 'stripe', 'axiom', 'openrouter']) {
    assert.equal(evaluate(go1.if, wave1({ [root]: 'true' })), true, root);
  }
  assert.equal(
    evaluate(go1.if, {
      ...wave1({ gcp: 'true' }),
      'plan-axiom': { result: 'failure', outputs: {} },
    }),
    true,
    'a failed plan on one side',
  );
});

// CI runs on main are never cancelled, so main can move during the CI wait and the run still passes.
test('both checks that main has not moved run after the CI wait', () => {
  assert.ok(go1.needs.includes('ci'), 'go-1');
  assert.ok(workflow.jobs['go-2'].needs.includes('stage-gcp'), 'go-2');
  assert.ok(workflow.jobs['stage-gcp'].needs.includes('ci'), 'stage-gcp');
});

test('dev applies wait for no approval: no job runs in a GitHub environment', () => {
  for (const [name, j] of Object.entries(workflow.jobs)) {
    assert.equal(j.environment, undefined, name);
  }
  for (const name of ['go-1', 'go-2']) {
    assert.deepEqual(workflow.jobs[name].permissions, {}, name);
  }
});

test('this workflow signs in only as dev identities, so it can never apply production', () => {
  const text = readFileSync(
    fileURLToPath(
      new URL('../../../.github/workflows/tofu-apply.yml', import.meta.url),
    ),
    'utf8',
  );
  const accounts = text.match(/[\w-]+@[\w-]+\.iam\.gserviceaccount\.com/g);
  assert.ok(accounts.length > 0);
  for (const account of accounts) {
    assert.match(account, /@heisreal-dev\.iam\.gserviceaccount\.com$/);
  }
  assert.doesNotMatch(
    text,
    /service_account: (?!\$\{\{ env\.(DEPLOYER|TF_BUNNY) \}\})/,
  );
});

// CIT4 D (12 December 2026): cluster and images read gcp's outputs. When gcp's plan changes only
// Cloud Run images and no output (plan-gcp's `wave2` is early, tools/scripts/tf-wave2.sh), they
// plan as soon as gcp's plan is ready, beside the CI wait; otherwise after gcp's apply, as
// before. Exactly one plan job per root runs, and every gate stays on go-2 and the applies.
// cloudflare (the worker shell's tunnels, #418) reads gcp's worker machines and media-worker
// identity, so it is in wave 2 as cluster is.
const wave2Jobs = {
  cluster: ['plan-cluster', 'plan-cluster-late'],
  images: ['plan-images', 'plan-images-late'],
  cloudflare: ['plan-cloudflare', 'plan-cloudflare-late'],
};
const dispatchedImages = {
  'github.event_name': 'workflow_dispatch',
  'inputs.images': true,
};
const withContext = (expression, context) =>
  Object.entries(context).reduce(
    (text, [name, value]) =>
      text.replaceAll(
        name,
        typeof value === 'string' ? `'${value}'` : String(value),
      ),
    expression,
  );
const ifOf = (name) => workflow.jobs[name].if ?? 'success()';
const runs = (name, needs, context = dispatchedImages) => {
  const expression = withContext(ifOf(name), context);
  // A job without always() runs only when every need succeeded.
  if (!/always\(\)/.test(expression)) {
    const allPassed = workflow.jobs[name].needs.every(
      (n) => needs[n]?.result === 'success',
    );
    if (!allPassed) return false;
  }
  return evaluate(expression.replace(/success\(\)/g, 'true'), needs);
};
const goOn = { result: 'success', outputs: { go: 'true' } };
const gcpPlan = (wave2) => ({
  result: 'success',
  outputs: { changes: 'true', wave2 },
});
const wave1Done = (wave2) => ({
  target: { result: 'success' },
  'plan-gcp': gcpPlan(wave2),
  'stage-gcp': { result: 'success', outputs: { result: 'ok' } },
  'go-1': goOn,
});

test('early plans need only target and plan-gcp, so they start beside the CI wait', () => {
  for (const [early, late] of Object.values(wave2Jobs)) {
    assert.deepEqual([...workflow.jobs[early].needs].sort(), [
      'plan-gcp',
      'target',
    ]);
    for (const need of ['stage-gcp', 'go-1', 'plan-gcp'])
      assert.ok(
        workflow.jobs[late].needs.includes(need),
        `${late} must need ${need}`,
      );
  }
});

test('the two plan jobs of a root have the same steps', () => {
  for (const [early, late] of Object.values(wave2Jobs))
    assert.deepEqual(workflow.jobs[late].steps, workflow.jobs[early].steps);
});

test('wave2 early runs only the early plans; anything else only the late ones', () => {
  for (const [early, late] of Object.values(wave2Jobs)) {
    assert.equal(runs(early, wave1Done('early')), true, early);
    assert.equal(runs(late, wave1Done('early')), false, late);
    for (const wave2 of ['late', '']) {
      assert.equal(
        runs(early, wave1Done(wave2)),
        false,
        `${early} on '${wave2}'`,
      );
      assert.equal(runs(late, wave1Done(wave2)), true, `${late} on '${wave2}'`);
    }
  }
});

test('a failed gcp plan plans neither, as before', () => {
  const failed = {
    ...wave1Done(''),
    'plan-gcp': { result: 'failure', outputs: {} },
    'stage-gcp': {
      result: 'success',
      outputs: { result: 'blocked: plan failure' },
    },
  };
  for (const jobs of Object.values(wave2Jobs))
    for (const name of jobs) assert.equal(runs(name, failed), false, name);
});

test('images plan only when dispatched with images, at either time', () => {
  const notAsked = {
    'github.event_name': 'workflow_run',
    'inputs.images': false,
  };
  assert.equal(runs('plan-images', wave1Done('early'), notAsked), false);
  assert.equal(runs('plan-images-late', wave1Done('late'), notAsked), false);
});

test('an early plan still applies only after gcp: go-2 needs stage-gcp ok and go-1', () => {
  const go2 = workflow.jobs['go-2'];
  assert.ok(go2.needs.includes('stage-gcp'));
  const earlyChanged = {
    ...wave1Done('early'),
    'plan-cluster': { result: 'success', outputs: { changes: 'true' } },
    'plan-cluster-late': { result: 'skipped', outputs: {} },
  };
  assert.equal(evaluate(go2.if, earlyChanged), true);
  for (const broken of [
    {
      'stage-gcp': {
        result: 'success',
        outputs: { result: 'blocked: apply failure' },
      },
    },
    { 'stage-gcp': { result: 'skipped', outputs: {} } },
    { 'go-1': { result: 'success', outputs: { go: 'false' } } },
  ])
    assert.equal(evaluate(go2.if, { ...earlyChanged, ...broken }), false);
  const lateChanged = {
    ...wave1Done('late'),
    'plan-cluster': { result: 'skipped', outputs: {} },
    'plan-images-late': { result: 'success', outputs: { changes: 'true' } },
  };
  assert.equal(evaluate(go2.if, lateChanged), true);
});

test('cluster and images apply from whichever plan ran, still needing ci and go-2', () => {
  for (const [root, [early, late]] of Object.entries(wave2Jobs)) {
    const apply = workflow.jobs[`apply-${root}`];
    for (const need of ['ci', 'go-2', 'apply-gcp', early, late])
      assert.ok(apply.needs.includes(need), `apply-${root} must need ${need}`);
    for (const [ran, skipped] of [
      [early, late],
      [late, early],
    ]) {
      const needs = {
        ci: { result: 'success' },
        'go-2': goOn,
        // The early jobs run only when plan-gcp chose early (and gcp wasn't planned again).
        'plan-gcp': { outputs: { wave2: ran === early ? 'early' : 'late' } },
        [ran]: {
          result: 'success',
          outputs: { changes: 'true', object: 'gs://x' },
        },
        [skipped]: { result: 'skipped', outputs: {} },
      };
      assert.equal(
        evaluate(apply.if, needs),
        true,
        `apply-${root} from ${ran}`,
      );
      assert.equal(
        evaluate(apply.if, { ...needs, ci: { result: 'failure' } }),
        false,
        `apply-${root} from ${ran}, CI failed`,
      );
      assert.equal(
        evaluate(apply.env.OBJECT.replace(/^\$\{\{\s*|\s*\}\}$/g, ''), needs),
        'gs://x',
      );
    }
  }
});

test("each wave 2 stage reads the plan job plan-gcp's wave2 chose", () => {
  for (const [root, [early, late]] of Object.entries(wave2Jobs)) {
    const env = workflow.jobs[`stage-${root}`].steps.find(
      (s) => s.id === 'stage',
    ).env;
    const value = (text, needs) =>
      evaluate(text.replace(/^\$\{\{\s*|\s*\}\}$/g, ''), needs);
    const early_ = {
      'plan-gcp': gcpPlan('early'),
      [early]: { result: 'failure', outputs: {} },
      [late]: { result: 'skipped', outputs: {} },
    };
    assert.equal(value(env.PLAN, early_), 'failure');
    const late_ = {
      'plan-gcp': gcpPlan('late'),
      [early]: { result: 'skipped', outputs: {} },
      [late]: { result: 'success', outputs: { changes: 'false' } },
    };
    assert.equal(value(env.PLAN, late_), 'success');
    assert.equal(value(env.CHANGES, late_), 'false');
  }
});

test('a cloudflare change goes to go-2, and its apply waits for it (#418)', () => {
  const go2 = workflow.jobs['go-2'];
  for (const [ran, skipped, wave2] of [
    ['plan-cloudflare', 'plan-cloudflare-late', 'early'],
    ['plan-cloudflare-late', 'plan-cloudflare', 'late'],
  ]) {
    assert.ok(go2.needs.includes(ran), `go-2 must need ${ran}`);
    assert.equal(
      evaluate(go2.if, {
        ...wave1Done(wave2),
        [ran]: { result: 'success', outputs: { changes: 'true' } },
        [skipped]: { result: 'skipped', outputs: {} },
      }),
      true,
      ran,
    );
  }
});

test('cloudflare is planned and applied as tf-deployer, with its token masked first (#418)', () => {
  for (const name of ['plan-cloudflare', 'apply-cloudflare']) {
    const steps = workflow.jobs[name].steps;
    const auth = steps.findIndex((s) => s.uses === './.github/actions/tofu');
    const mask = steps.findIndex(
      (s) => s.run === 'tools/scripts/tf.sh cloudflare-mask',
    );
    const tofu = steps.findIndex((s) =>
      /tf\.sh cloudflare (init|plan|apply)/.test(s.run ?? ''),
    );
    assert.equal(steps[auth].with.service_account, '${{ env.DEPLOYER }}', name);
    assert.ok(auth < mask && mask < tofu, `${name}: sign in, mask, then tofu`);
  }
});

test('a superseded run reports cloudflare too', () => {
  const run = workflow.jobs.superseded.steps.find((s) =>
    /tf-superseded\.sh/.test(s.run ?? ''),
  );
  assert.match(run.run, /"cloudflare=\$CLOUDFLARE"/);
  for (const need of [
    'plan-cloudflare',
    'plan-cloudflare-late',
    'apply-cloudflare',
    'stage-cloudflare',
  ])
    assert.ok(workflow.jobs.superseded.needs.includes(need), need);
});
