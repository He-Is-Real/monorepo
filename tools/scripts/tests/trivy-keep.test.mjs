// tools/scripts/trivy-keep.sh: the image scan keeps the findings with a fix and any that CISA
// lists as attacked, and drops the rest; it never passes a scan through when the catalogue is
// broken, so an attacked flaw can't vanish with it (SCN-2).
//
//   node --test tools/scripts/tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './temp-folder.mjs';

const script = fileURLToPath(new URL('../trivy-keep.sh', import.meta.url));
const dir = tempFolder('trivy-keep-');
let n = 0;
const file = (content) => {
  const path = join(dir, `${n++}.json`);
  if (content !== undefined)
    writeFileSync(
      path,
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  return path;
};
const keep = (report, kev) =>
  spawnSync('bash', [script, file(report), file(kev)], { encoding: 'utf8' });

const vuln = (id, fixed) => ({
  VulnerabilityID: id,
  PkgName: 'p',
  ...(fixed === undefined ? {} : { FixedVersion: fixed }),
});
const report = {
  SchemaVersion: 2,
  Metadata: { OS: { Family: 'debian', Name: '13.8' } },
  Results: [
    {
      Class: 'os-pkgs',
      Vulnerabilities: [
        vuln('CVE-FIXED', '1.2.3'),
        vuln('CVE-UNFIXED'),
        vuln('CVE-EMPTY-FIX', ''),
        vuln('CVE-2024-1111'),
      ],
    },
    { Class: 'lang-pkgs', Target: 'x' },
  ],
};
const catalogue = {
  vulnerabilities: [
    { cveID: 'CVE-2024-0001' },
    { cveID: 'CVE-2024-1111' },
    { cveID: 'CVE-2024-2222' },
  ],
};

test('keeps findings with a fix and attacked ones without, drops the rest and leaves the report whole', () => {
  const out = keep(report, catalogue);
  assert.equal(out.status, 0, out.stderr);
  const kept = JSON.parse(out.stdout);
  assert.deepEqual(
    kept.Results[0].Vulnerabilities.map((v) => v.VulnerabilityID),
    ['CVE-FIXED', 'CVE-2024-1111'],
  );
  assert.deepEqual(kept.Metadata, report.Metadata);
  assert.deepEqual(kept.Results[1], report.Results[1]);
});

test('a missing, broken or empty catalogue fails rather than passing the scan through', () => {
  for (const [name, kev] of Object.entries({
    missing: undefined,
    'not JSON': '{',
    empty: { vulnerabilities: [] },
    'another file': { Results: [] },
    'not a list': { vulnerabilities: { cveID: 'CVE-2024-0001' } },
    'a list of text': { vulnerabilities: 'CVE-2024-0001' },
    'entries without a CVE id': {
      vulnerabilities: [{ cveID: 'CVE-2024-0001' }, {}],
    },
    'an id that is not a CVE': { vulnerabilities: [{ cveID: 'x' }] },
  })) {
    const out = keep(report, kev);
    assert.equal(out.status, 1, name);
    assert.equal(out.stdout, '', name);
    assert.match(out.stderr, /Known Exploited Vulnerabilities/, name);
  }
});

test('a broken report fails', () => {
  assert.notEqual(keep('{', catalogue).status, 0);
});

test('wrong use exits 64', () => {
  assert.equal(spawnSync('bash', [script], { encoding: 'utf8' }).status, 64);
});
