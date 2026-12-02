// The code-shape rules (Joel, 1 Dec 2026; the shaping-code skill). Every project's
// eslint.config.mjs spreads the root config, which spreads `shapeConfigs`.
//
// - A production file holds at most 500 lines of code (blank lines and comments not counted), and a
//   function has a complexity of at most 15. Tests and generated output are exempt.
// - `heisreal/no-query-in-controller`: a controller (`*.controller.ts`) handles the request and
//   calls its feature's store (`<feature>.store.ts`); it runs no SurrealDB query and holds no
//   SurrealQL. Comments never count.
//
// An exception only where splitting would truly make the code worse: an eslint-disable comment on
// the smallest scope, with the reason after `--`.

import { fileURLToPath } from 'node:url';

/** The repository root: the size limits' globs are relative to it from every project's config. */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Tests, their helpers and fixtures, and generated output: exempt from the size limits. Every test
 * runner's include pattern in the repository falls under one of these (Vitest `*.spec.ts` in `src`,
 * `integration/`, `scale/`; Jest `*.spec.tsx`/`*.test.*`; Playwright `*.e2e.ts` in `apps/web/e2e`;
 * Node's runner `tests/*.test.mjs`), with each suite's helper folder. Two suites are named by their
 * project, because their folder names could hold production code elsewhere: media-worker's `compat`
 * suite and dev-seed's `behavioural` suite (`*.behaviour.ts`, `*.developer.ts`).
 */
export const TEST_FILES = [
  '**/*.spec.*',
  '**/*.test.*',
  '**/*.*-spec.*', // int-spec, scale-spec, compat-spec
  '**/e2e/**',
  'apps/dev-seed/behavioural/**',
  '**/integration/**',
  '**/scale/**',
  'apps/media-worker/compat/**',
  '**/tests/**',
  '**/testing/**',
  '**/testing.ts',
  '**/fixtures/**',
  '**/.next/**',
  '**/dist/**',
  '**/out-tsc/**',
];

/** surrealdb.js methods that run a statement whatever the receiver is called. */
const QUERY_METHODS = new Set(['query', 'beginTransaction', 'relate', 'live']);
/** surrealdb.js methods whose names are common elsewhere (Map#delete): only on a database. */
const RECORD_METHODS = new Set([
  'select',
  'create',
  'insert',
  'update',
  'upsert',
  'merge',
  'patch',
  'delete',
  'run',
]);
const DATABASE_NAME = /^(db|tx|surreal|database|transaction)$|(Db|Surreal)$/;
/** Our own helpers in @heisreal/database that run SurrealQL. */
const QUERY_HELPERS = new Set(['runQuery']);

/**
 * SurrealQL text: a statement keyword in capitals followed by what only a statement has, a
 * function call `fn::…`, or a `type::` cast. `DELETE /v1/…` or `HttpStatus.CREATED` never match.
 */
const SURREALQL = new RegExp(
  [
    '\\bSELECT\\b[\\s\\S]*\\bFROM\\b',
    '\\b(UPDATE|UPSERT|CREATE)\\s+(ONLY\\s+)?[$\\w:⟨`]+[\\s\\S]*\\b(SET|MERGE|CONTENT|REPLACE|PATCH|WHERE|RETURN)\\b',
    '\\bDELETE\\s+(FROM\\s+)?(ONLY\\s+)?[$a-z_⟨`]',
    '\\bINSERT\\s+(IGNORE\\s+)?INTO\\b',
    '\\bRELATE\\s+[$\\w]',
    '\\bBEGIN\\s+TRANSACTION\\b',
    '\\bLET\\s+\\$\\w',
    '\\bfn::\\w',
    '\\btype::\\w+\\(',
  ].join('|'),
);

const nameOf = (node) =>
  node.type === 'Identifier'
    ? node.name
    : node.type === 'MemberExpression' && !node.computed
      ? node.property.name
      : node.type === 'ThisExpression'
        ? 'this'
        : null;

const noQueryInController = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A controller runs no SurrealDB query and holds no SurrealQL: its feature store does.',
    },
    schema: [],
    messages: {
      call: "A controller runs no SurrealDB query ({{name}}); call the feature's store (<feature>.store.ts).",
      text: "SurrealQL in a controller; it belongs in the feature's store (<feature>.store.ts).",
    },
  },
  create(context) {
    const text = (node, value) => {
      if (SURREALQL.test(value)) context.report({ node, messageId: 'text' });
    };
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'Identifier' && QUERY_HELPERS.has(callee.name)) {
          context.report({
            node,
            messageId: 'call',
            data: { name: callee.name },
          });
          return;
        }
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        const method = callee.property.name;
        const onDatabase = DATABASE_NAME.test(nameOf(callee.object) ?? '');
        if (
          QUERY_METHODS.has(method) ||
          (onDatabase && RECORD_METHODS.has(method))
        ) {
          context.report({
            node,
            messageId: 'call',
            data: { name: `.${method}()` },
          });
        }
      },
      TaggedTemplateExpression(node) {
        if (nameOf(node.tag) === 'surql') {
          context.report({
            node,
            messageId: 'call',
            data: { name: 'surql`…`' },
          });
        }
      },
      Literal(node) {
        if (typeof node.value === 'string') text(node, node.value);
      },
      TemplateLiteral(node) {
        text(
          node,
          node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' '),
        );
      },
    };
  },
};

export const shapePlugin = {
  meta: { name: 'heisreal' },
  rules: { 'no-query-in-controller': noQueryInController },
};

/** For the root eslint.config.mjs. */
export const shapeConfigs = [
  {
    // Globs from the repository root, whichever project's eslint.config.mjs loads this.
    basePath: ROOT,
    files: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    ignores: TEST_FILES,
    rules: {
      'max-lines': [
        'error',
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
      complexity: ['error', 15],
    },
  },
  {
    files: ['**/*.controller.ts'],
    plugins: { heisreal: shapePlugin },
    rules: { 'heisreal/no-query-in-controller': 'error' },
  },
];
