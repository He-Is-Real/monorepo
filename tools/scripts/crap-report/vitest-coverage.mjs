// One Vitest config run with V8 coverage, for the CRAP report (../crap-report.mjs) and, run as a
// command, for the cached Nx targets of tools/nx/crap-coverage.mjs:
//
//   node tools/scripts/crap-report/vitest-coverage.mjs apps/api-user/vitest.config.mts
//
// The command keeps only the source the report scores, under repository paths: Nx may replay the
// file in another worktree, and its cache is small.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const NOT_SERVICES = ['apps/web/', 'libs/web-ui/'];

/** Whether a repository path belongs to a service or a library the report scores. */
export const isService = (path) =>
  !NOT_SERVICES.some((p) => path.startsWith(p));
/** The Vitest configs the report runs: unit and integration, not scale, image or compat. */
export const isServiceConfig = (path) =>
  /^(apps|libs)\/[^/]+\/vitest(\.integration)?\.config\.mts$/.test(path) &&
  isService(path);
/** Whether the report scores the TypeScript file at a repository path. */
export const isScoredSource = (path) =>
  /^(apps|libs)\/[^/]+\/src\/.*\.tsx?$/.test(path) &&
  !/\.(spec|test|d)\.ts$/.test(path) &&
  isService(path);

/** Where a config's Nx target leaves its coverage. */
export const coverageFolder = (config) =>
  `test-output/crap-coverage/${config.replaceAll('/', '_')}`;

/** Runs one Vitest config with V8 coverage into dir; true when its tests passed. */
export function runWithCoverage(config, dir) {
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      '--config',
      basename(config),
      '--coverage.enabled',
      '--coverage.provider=v8',
      '--coverage.reporter=json',
      `--coverage.reportsDirectory=${dir}`,
      // Libraries sit outside the app's root; the report keeps only service source.
      '--coverage.allowExternal',
    ],
    { cwd: join(repo, dirname(config)), stdio: 'inherit' },
  );
  return result.status === 0;
}

/** Istanbul coverage by absolute path → the scored files only, by repository path. */
export function portable(coverage, root = repo) {
  return Object.fromEntries(
    Object.entries(coverage)
      .map(([path, data]) => [relative(root, path), data])
      .filter(([path]) => isScoredSource(path))
      .map(([path, { statementMap, s }]) => [path, { statementMap, s }]),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const config = process.argv[2];
  const dir = join(repo, coverageFolder(config));
  rmSync(dir, { recursive: true, force: true });
  if (runWithCoverage(config, dir)) {
    const file = join(dir, 'coverage-final.json');
    const coverage = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify(portable(coverage)));
  } else {
    process.exitCode = 1;
  }
}
