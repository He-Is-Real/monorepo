import nx from '@nx/eslint-plugin';
import { shapeConfigs } from './tools/eslint/shape.mjs';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/.next',
      '**/out-tsc',
      '**/vitest.config.*.timestamp*',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          // Apps and libraries import only libraries (Nx also refuses any import of an app).
          // The website never imports server-only libraries (scope:server: database, sign-in,
          // health, story cards, worker identity): it may import only web and shared ones. This is
          // an allow-list because Nx checks it on direct imports, while notDependOnLibsWithTags
          // would also follow http -> database, which web's /rate-limits import never loads.
          // The server-only entry points of shared libraries (http, secrets, logging, roles) are
          // banned for apps/web and libs/web-ui in tools/eslint/server-entry-points.mjs.
          depConstraints: [
            { sourceTag: 'type:app', onlyDependOnLibsWithTags: ['type:lib'] },
            { sourceTag: 'type:lib', onlyDependOnLibsWithTags: ['type:lib'] },
            { sourceTag: 'type:infra', onlyDependOnLibsWithTags: ['type:lib'] },
            {
              sourceTag: 'scope:web',
              onlyDependOnLibsWithTags: ['scope:web', 'scope:shared'],
            },
          ],
        },
      ],
    },
  },
  // File size, function complexity and no queries in controllers (Joel, 1 Dec 2026; the shaping-code
  // skill): tools/eslint/shape.mjs.
  ...shapeConfigs,
];
