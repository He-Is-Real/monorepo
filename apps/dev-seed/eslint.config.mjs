import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  // Browser tests against dev take `test` from @heisreal/policy-watch, which fails a test when the
  // browser reports that the page policy refused, or would refuse, a load (HDR-4).
  {
    files: ['behavioural/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@playwright/test',
              importNames: ['test'],
              message:
                "Import test from '@heisreal/policy-watch', which fails on page policy refusals.",
            },
          ],
        },
      ],
    },
  },
];
