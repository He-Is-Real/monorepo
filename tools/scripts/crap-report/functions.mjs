// Each service function with its complexity, from ESLint's `complexity` rule, under its qualified
// name (see ../crap-report.mjs, "Names").
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url));

/** ESLint set up to report every function's complexity with its whole range. */
export async function complexityLinter() {
  const { ESLint } = await import('eslint');
  const { builtinRules } = await import('eslint/use-at-your-own-risk');
  const tseslint = (await import('typescript-eslint')).default;
  const core = builtinRules.get('complexity');
  // The core rule, reporting every function (max 0) with its whole range, not just its head,
  // under its qualified name (qualifiedNames).
  const all = {
    meta: core.meta,
    create: (context) => {
      const paths = qualifiedNames();
      const listeners = core.create(
        Object.create(context, {
          options: { value: [0] },
          report: {
            value: ({ node, data }) =>
              context.report({
                loc: node.loc,
                message: JSON.stringify([
                  `${data.name.replace(/\s*'.*$/s, '')} '${paths.get(node)}'`,
                  data.complexity,
                ]),
              }),
          },
        }),
      );
      const prior = listeners[':function'];
      listeners[':function'] = (node) => {
        paths.enter(node);
        prior?.(node);
      };
      return listeners;
    },
  };
  return new ESLint({
    cwd: repo,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { crap: { rules: { complexity: all } } },
        rules: { 'crap/complexity': 'warn' },
      },
    ],
    ignorePatterns: [
      'apps/web/**',
      'libs/web-ui/**',
      '**/*.spec.ts',
      '**/*.test.ts',
      '**/*.d.ts',
    ],
  });
}

const FUNCTIONS = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);
const MEMBERS = new Set([
  'MethodDefinition',
  'TSAbstractMethodDefinition',
  'Property',
  'PropertyDefinition',
]);

const keyName = (key, computed) => {
  if (key.type === 'PrivateIdentifier') return `#${key.name}`;
  if (!computed && key.type === 'Identifier') return key.name;
  return key.type === 'Literal' ? String(key.value) : null;
};

/** A function's, class's or object's own name: its id, or the variable, member or property it is. */
function ownName(node) {
  if (node.id?.name) return node.id.name;
  const { parent } = node;
  if (
    parent?.type === 'VariableDeclarator' &&
    parent.id.type === 'Identifier'
  ) {
    return parent.id.name;
  }
  if (MEMBERS.has(parent?.type) && parent.value === node) {
    return keyName(parent.key, parent.computed);
  }
  if (
    parent?.type === 'AssignmentExpression' &&
    parent.right === node &&
    parent.left.type === 'MemberExpression'
  ) {
    return keyName(parent.left.property, parent.left.computed);
  }
  return null;
}

/**
 * Each function's qualified name, set on entering it (source order): the functions, classes and
 * named objects around it, then its own name, joined by dots (`Bunny.waitForVideo`, `main.step`).
 * An unnamed one is `<anonymous n>`, n counting the unnamed functions under the same name from 1.
 */
function qualifiedNames() {
  const paths = new WeakMap();
  const unnamed = new Map();
  return {
    get: (node) => paths.get(node),
    enter(node) {
      const around = [];
      let outer = '';
      for (let a = node.parent; a; a = a.parent) {
        if (FUNCTIONS.has(a.type)) {
          outer = paths.get(a);
          break;
        }
        if (a.type === 'ClassDeclaration' || a.type === 'ClassExpression') {
          around.unshift(ownName(a) ?? '<class>');
        } else if (a.type === 'ObjectExpression') {
          const name = ownName(a);
          if (name) around.unshift(name);
        }
      }
      const prefix = [outer, ...around].filter(Boolean).join('.');
      let own = ownName(node);
      if (own === null) {
        const n = (unnamed.get(prefix) ?? 0) + 1;
        unnamed.set(prefix, n);
        own = `<anonymous ${n}>`;
      }
      paths.set(node, prefix ? `${prefix}.${own}` : own);
    },
  };
}

/** One ESLint result → functions ({ file, name, complexity, loc }). */
export function functionsIn(result, file) {
  return result.messages.map((m) => {
    if (m.ruleId !== 'crap/complexity') {
      throw new Error(`${result.filePath}:${m.line}: ${m.message}`);
    }
    const [name, complexity] = JSON.parse(m.message);
    return {
      file,
      name,
      complexity,
      // ESLint columns are 1-based; Istanbul's are 0-based.
      loc: {
        start: { line: m.line, column: m.column - 1 },
        end: { line: m.endLine, column: m.endColumn - 1 },
      },
    };
  });
}

/** Every function in the service source with its complexity and full location. */
export async function complexities(eslint) {
  const results = await eslint.lintFiles([
    'apps/*/src/**/*.{ts,tsx}',
    'libs/*/src/**/*.{ts,tsx}',
  ]);
  return results.flatMap((r) => functionsIn(r, relative(repo, r.filePath)));
}

/**
 * Whether a qualified name holds an unnamed function's position (`<anonymous n>`). Such a name
 * moves to another function when unnamed functions are added or reordered, so it never takes a
 * ceiling or matches the base.
 */
export const positional = (name) => name.includes('<anonymous ');
