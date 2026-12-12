// tools/scripts/tf-wave2.sh: may the cluster and images plans in tofu-apply.yml be made before
// gcp's apply (CIT4 D, project/context/research/ci-timing.html)? Yes only when gcp's saved plan
// changes nothing but Cloud Run service and job images, in place, and no output: those plans
// read gcp's outputs, so then the early plans stay right. Anything else, or a plan it can't
// read, plans them after the gcp apply, as before.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../tf-wave2.sh', import.meta.url));

const wave2 = (plan) => {
  const input = typeof plan === 'string' ? plan : JSON.stringify(plan);
  const result = spawnSync(script, [], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.trim();
};

const serviceBlock = (image, env = 'a') => ({
  name: 'web',
  uri: 'https://web-abc.a.run.app',
  template: [
    {
      service_account: 'web@heisreal-dev.iam.gserviceaccount.com',
      containers: [
        {
          image,
          env: [{ name: 'MODE', value: env }],
          resources: [{ limits: { memory: '512Mi' } }],
        },
      ],
    },
  ],
});
const jobBlock = (image) => ({
  name: 'dev-seed',
  template: [{ template: [{ containers: [{ image, args: ['seed'] }] }] }],
});
const unknownNothing = { template: [{ containers: [{ env: [{}] }] }] };

const change = (address, type, actions, before, after, extra = {}) => ({
  address,
  mode: 'managed',
  type,
  change: { actions, before, after, after_unknown: {}, ...extra },
});
const serviceImage = change(
  'module.gcp.google_cloud_run_v2_service.web',
  'google_cloud_run_v2_service',
  ['update'],
  serviceBlock('apps/web@sha256:111'),
  serviceBlock('apps/web@sha256:222'),
  { after_unknown: unknownNothing },
);
const jobImage = change(
  'module.gcp.google_cloud_run_v2_job.dev_seed[0]',
  'google_cloud_run_v2_job',
  ['update'],
  jobBlock('apps/dev-seed@sha256:111'),
  jobBlock('apps/dev-seed@sha256:222'),
);
const unchanged = change(
  'module.gcp.google_storage_bucket.backups',
  'google_storage_bucket',
  ['no-op'],
  { name: 'b' },
  { name: 'b' },
);
const outputs = (actions = ['no-op']) => ({
  gcp: { actions, before: { web_url: 'x' }, after: { web_url: 'x' } },
});
const plan = (resourceChanges, outputChanges = outputs()) => ({
  format_version: '1.2',
  errored: false,
  resource_changes: resourceChanges,
  output_changes: outputChanges,
});

test('only Cloud Run service and job images change, in place → early', () => {
  assert.equal(wave2(plan([serviceImage, jobImage, unchanged])), 'early');
});

test('no changes at all → early', () => {
  assert.equal(wave2(plan([unchanged])), 'early');
  assert.equal(wave2(plan([])), 'early');
});

test('an image change plus another attribute of the same service → late', () => {
  const envToo = {
    ...serviceImage,
    change: {
      ...serviceImage.change,
      after: serviceBlock('apps/web@sha256:222', 'b'),
    },
  };
  assert.equal(
    wave2(plan([envToo])),
    'late: changes beyond Cloud Run images: update module.gcp.google_cloud_run_v2_service.web',
  );
});

test('a value only known after the apply, beyond the image → late', () => {
  const unknown = {
    ...serviceImage,
    change: {
      ...serviceImage.change,
      after_unknown: {
        template: [{ containers: [{ env: [{ value: true }] }] }],
      },
    },
  };
  assert.match(wave2(plan([unknown])), /^late: .*service\.web$/);
});

test('a Cloud Run service replaced, created or deleted → late', () => {
  for (const actions of [
    ['delete', 'create'],
    ['create', 'delete'],
    ['create'],
    ['delete'],
  ]) {
    const other = {
      ...serviceImage,
      change: { ...serviceImage.change, actions },
    };
    assert.match(wave2(plan([other])), /^late: /, actions.join(','));
  }
});

test('any other resource changing → late, naming every address', () => {
  const bucket = change(
    'module.gcp.google_storage_bucket.backups',
    'google_storage_bucket',
    ['update'],
    { name: 'b', labels: {} },
    { name: 'b', labels: { a: 'b' } },
  );
  const read = {
    ...change(
      'module.gcp.data.google_project.this',
      'google_project',
      ['read'],
      null,
      {},
    ),
    mode: 'data',
  };
  assert.equal(
    wave2(plan([serviceImage, bucket, read])),
    'late: changes beyond Cloud Run images: update module.gcp.google_storage_bucket.backups, read module.gcp.data.google_project.this',
  );
});

test('an image field on a resource that is not Cloud Run → late', () => {
  const vm = change(
    'module.gcp.google_compute_instance.worker',
    'google_compute_instance',
    ['update'],
    { template: [{ containers: [{ image: 'a' }] }] },
    { template: [{ containers: [{ image: 'b' }] }] },
  );
  assert.match(wave2(plan([vm])), /^late: .*compute_instance\.worker$/);
});

test('any output changing → late, even when only images change', () => {
  assert.equal(
    wave2(plan([serviceImage], outputs(['update']))),
    'late: outputs change: gcp',
  );
  assert.equal(
    wave2(plan([unchanged], { gcp: { actions: ['create'] } })),
    'late: outputs change: gcp',
  );
});

test('no outputs: OpenTofu 1.13 leaves output_changes out → early', () => {
  const noOutputs = plan([serviceImage, unchanged]);
  delete noOutputs.output_changes;
  assert.equal(wave2(noOutputs), 'early');
});

test('a plan it cannot read → late', () => {
  const unreadable = 'late: could not read the plan';
  const good = plan([serviceImage]);
  const noResources = { ...good, resource_changes: undefined };
  for (const input of [
    '',
    'not json',
    '[]',
    'null',
    JSON.stringify(good) + JSON.stringify(good),
    { format_version: '1.2' },
    noResources,
    { ...good, resource_changes: null, output_changes: null },
    { ...good, output_changes: null },
    { ...good, resource_changes: {} },
    { ...good, output_changes: [] },
    {
      ...good,
      format_version: '99.0',
      resource_changes: [],
      output_changes: {},
    },
    { ...good, format_version: '2.0' },
    { ...good, format_version: 1.2 },
    { ...good, format_version: undefined },
    { ...good, errored: true },
    { ...good, errored: undefined },
    { ...good, resource_changes: [null] },
    { ...good, resource_changes: [{ ...serviceImage, change: {} }] },
    { ...good, resource_changes: [{ ...serviceImage, address: undefined }] },
    { ...good, output_changes: { gcp: {} } },
  ]) {
    assert.equal(wave2(input), unreadable, JSON.stringify(input));
  }
});

test('never prints values from the plan, which may be secret', () => {
  const secret = {
    ...serviceImage,
    change: {
      ...serviceImage.change,
      after: serviceBlock('apps/web@sha256:222', 'hunter2-secret'),
    },
  };
  assert.doesNotMatch(wave2(plan([secret])), /hunter2|sha256/);
});

test('usage: any argument → exit 64', () => {
  const result = spawnSync(script, ['plan.json'], {
    input: '',
    encoding: 'utf8',
  });
  assert.equal(result.status, 64);
});
