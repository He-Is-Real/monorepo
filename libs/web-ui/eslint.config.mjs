import nx from '@nx/eslint-plugin';
import baseConfig from '../../eslint.config.mjs';
import webUi from './eslint/index.mjs';
import { a11yWarnings } from '../../tools/eslint/a11y.mjs';
import {
  serverEntryPointPaths,
  serverEntryPointSelectors,
} from '../../tools/eslint/server-entry-points.mjs';

export default [
  ...nx.configs['flat/react'],
  ...baseConfig,
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    // The website's library never loads server-only entry points of shared libraries, nor
    // re-exports them (tools/eslint/server-entry-points.mjs).
    rules: {
      'no-restricted-imports': ['error', { paths: serverEntryPointPaths }],
      'no-restricted-syntax': ['error', ...serverEntryPointSelectors],
    },
  },
  {
    ignores: ['**/out-tsc'],
  },
  // Its own colours are the theme's too (eslint/index.mjs).
  ...webUi.configs.library,
  // jsx-a11y's recommended rules, as warnings only (WC7, tools/eslint/a11y.mjs).
  ...a11yWarnings,
];
