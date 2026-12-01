// Server-only entry points of libraries the website shares with the APIs (Joel, 1 Dec 2026).
// The Nx rule in eslint.config.mjs keeps the website and its libraries (scope:web) away from
// server-only libraries (scope:server). These libraries are shared: the website uses their light
// entry points (@heisreal/http/rate-limits, @heisreal/secrets/read, @heisreal/logging/event…),
// so the server-only ones are banned here, for apps/web and libs/web-ui, however they are loaded.

const ENTRY_POINTS = {
  '@heisreal/http':
    'API-only (NestJS, database): use @heisreal/http/rate-limits.',
  '@heisreal/http/wide-events':
    'API-only (Express): use @heisreal/logging/event.',
  '@heisreal/secrets': 'API-only (NestJS): use @heisreal/secrets/read.',
  '@heisreal/logging/nest': 'API-only (NestJS).',
  '@heisreal/roles': 'API-only (NestJS decorators).',
};

const SOURCES = `/^@heisreal\\u002F(${Object.keys(ENTRY_POINTS)
  .map((name) => name.slice('@heisreal/'.length).replace('/', '\\u002F'))
  .join('|')})$/`;
const MESSAGE = `Server-only entry point (${Object.keys(ENTRY_POINTS).join(', ')}).`;

/** For `no-restricted-imports` `paths`: static imports and re-exports. */
export const serverEntryPointPaths = Object.entries(ENTRY_POINTS).map(
  ([name, message]) => ({ name, message }),
);

/**
 * For `no-restricted-imports` `patterns`: apps/web's `@/` alias (`./src/*`) climbing out of src
 * (`@/../../../libs/http/src`). Nx already refuses plain relative paths into another project.
 */
export const aliasEscapePatterns = [
  {
    regex: '^@/(.*/)?\\.\\.(/|$)',
    message: '`@/` is for files inside src; import libraries by package name.',
  },
];

/**
 * `import(…)` and `require(…)` whose path matches `source` (an esquery regex), as a string or a
 * template literal without substitutions.
 */
const loads = (source, message) =>
  [
    ['ImportExpression', 'source'],
    ['CallExpression[callee.name="require"]', 'arguments.0'],
  ].flatMap(([call, path]) => [
    { selector: `${call}[${path}.value=${source}]`, message },
    {
      selector: `${call}[${path}.expressions.length=0][${path}.quasis.0.value.cooked=${source}]`,
      message,
    },
  ]);

/** For `no-restricted-syntax`: `import(…)` and `require(…)` of the same entry points. */
export const serverEntryPointSelectors = loads(SOURCES, MESSAGE);

/** For `no-restricted-syntax` in apps/web: the `@/` escape above, in `import(…)` and `require(…)`. */
export const aliasEscapeSelectors = loads(
  '/^@\\u002F(.*\\u002F)?\\.\\.(\\u002F|$)/',
  aliasEscapePatterns[0].message,
);
