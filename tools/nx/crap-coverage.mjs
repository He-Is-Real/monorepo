// Nx plugin: gives every service project the targets tools/scripts/crap-check.mjs runs,
// `crap-coverage` (unit tests) and `crap-coverage-integration`, one for each Vitest config the CRAP
// report reads. Cached: a project whose inputs did not change replays its coverage instead of
// running its tests. Inputs are those the project declares for `test` or `test-integration`, on top
// of its own files and its dependencies' source.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  coverageFolder,
  isServiceConfig,
} from '../scripts/crap-report/vitest-coverage.mjs';

const RUNNER = 'tools/scripts/crap-report/vitest-coverage.mjs';

/** A project's own inputs for a target, less those that read the output of a build (none runs here). */
function declaredInputs(root, target) {
  const path = join(root, 'package.json');
  if (!existsSync(path)) return [];
  const inputs = JSON.parse(readFileSync(path, 'utf8')).nx?.targets?.[target]
    ?.inputs;
  return (inputs ?? []).filter((i) => !i.dependentTasksOutputFiles);
}

export function coverageTarget(workspace, config) {
  const root = dirname(config);
  const integration = config.includes('.integration.');
  const declared = declaredInputs(
    join(workspace, root),
    integration ? 'test-integration' : 'test',
  );
  return {
    root,
    name: integration ? 'crap-coverage-integration' : 'crap-coverage',
    target: {
      executor: 'nx:run-commands',
      cache: true,
      inputs: [
        'default',
        '^production',
        ...declared.filter((i) => i !== 'default' && i !== '^production'),
        '{workspaceRoot}/tsconfig.json',
        '{workspaceRoot}/tsconfig.base.json',
        `{workspaceRoot}/${RUNNER}`,
        { externalDependencies: ['vitest', '@vitest/coverage-v8'] },
      ],
      outputs: [`{workspaceRoot}/${coverageFolder(config)}`],
      options: { command: `node ${RUNNER} ${config}` },
    },
  };
}

export const createNodesV2 = [
  '{apps,libs}/*/vitest{,.integration}.config.mts',
  (configs, _options, { workspaceRoot }) =>
    configs.filter(isServiceConfig).map((config) => {
      const { root, name, target } = coverageTarget(workspaceRoot, config);
      return [
        config,
        { projects: { [root]: { targets: { [name]: target } } } },
      ];
    }),
];
