// How long a deleted story stays in the database backups: the bucket's delete rule plus its soft
// delete. A Node test, not `tofu test`, because tools/scripts/test-links.mjs reads no .tftest.hcl.
//   node --test tools/scripts/tests/backup-retention.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (rel) =>
  readFileSync(
    fileURLToPath(new URL(`../../../infra/terraform/${rel}`, import.meta.url)),
    'utf8',
  );
const number = (text, pattern) => Number(text.match(pattern)?.[1]);

test('a backup is deleted after 23 days and gone for good 7 days later (REQ-DAT-052)', () => {
  const bucket = read('modules/gcp/backups.tf');
  // The delete rule has no other condition, such as a prefix that leaves the backups out.
  assert.match(
    bucket,
    /lifecycle_rule \{\s*condition \{\s*age = var\.backup_retention_days\s*\}\s*action \{\s*type = "Delete"\s*\}\s*\}/,
  );
  assert.doesNotMatch(bucket, /^\s*(versioning|retention_policy)\s*\{/m);
  assert.equal(
    number(bucket, /^\s*retention_duration_seconds = (\d+)(?: #.*)?$/m),
    7 * 24 * 60 * 60,
  );
  assert.equal(
    number(
      read('modules/gcp/variables.tf'),
      /^variable "backup_retention_days" \{[^}]*^\s*default\s*= (\d+)$/m,
    ),
    23,
  );
  assert.doesNotMatch(read('live/dev/gcp/main.tf'), /backup_retention_days/);
});
