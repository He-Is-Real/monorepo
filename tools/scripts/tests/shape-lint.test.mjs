// tools/eslint/shape.mjs: the code-shape lint rules (the shaping-code skill), through the root
// eslint.config.mjs as every project loads it.
//
//   node --test tools/scripts/tests/
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { tempFolder } from './temp-folder.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
// As on a fresh CI runner: Nx has no cached project graph, whatever this checkout has.
process.env.NX_WORKSPACE_DATA_DIRECTORY = tempFolder('shape-lint-test-');
// Off here, so it isn't run without the graph it needs: it would print a warning for every file.
// These tests check only the shape rules; each project's own lint runs it with the graph.
const overrideConfig = { rules: { '@nx/enforce-module-boundaries': 'off' } };
const eslint = new ESLint({ cwd: ROOT, overrideConfig });

async function rules(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => m.ruleId);
}

// Nx runs `eslint .` in each project's folder, with that project's eslint.config.mjs, which
// resolves globs from its own folder. So the size limits are checked both ways.
const byProject = new Map();
async function limitsBothWays(code, file) {
  const project = file.split('/').slice(0, 2).join('/');
  if (!byProject.has(project)) {
    byProject.set(
      project,
      new ESLint({ cwd: join(ROOT, project), overrideConfig }),
    );
  }
  const found = {};
  for (const [name, linter] of [
    ['root config', eslint],
    [`${project} config`, byProject.get(project)],
  ]) {
    const [result] = await linter.lintText(code, {
      filePath: join(ROOT, file),
    });
    found[name] = result.messages
      .map((m) => m.ruleId)
      .filter((r) => r === 'complexity' || r === 'max-lines');
  }
  return found;
}

const CONTROLLER = 'apps/api-user/src/app/probe/probe.controller.ts';
const STORE = 'apps/api-user/src/app/probe/probe.store.ts';
const QUERY = 'heisreal/no-query-in-controller';

describe('no SurrealDB query in a controller', () => {
  const refused = [
    ['runQuery', `export const f = (db: unknown) => runQuery(db, 'RETURN 1');`],
    ['db.query', `export const f = (db: any) => db.query('RETURN 1');`],
    [
      'this.db.query',
      `export class C { db: any; f() { return this.db.query(X); } }`,
    ],
    [
      'a transaction',
      `export const f = async (s: any) => s.beginTransaction();`,
    ],
    ['db.select', `export const f = (db: any) => db.select('story');`],
    ['tx.delete', `export const f = (tx: any) => tx.delete(id);`],
    ['surql tag', 'export const q = surql`RETURN 1`;'],
    ['SELECT … FROM', `export const Q = 'SELECT id FROM story WHERE x = $x';`],
    ['UPDATE … SET', 'export const Q = `UPDATE story:x SET title = $t`;'],
    ['DELETE', `export const Q = 'DELETE favourite WHERE in = $auth';`],
    ['a function', 'export const Q = `RETURN fn::submit_story($id)`;'],
    ['INSERT INTO', `export const Q = "INSERT INTO log $rows";`],
    ['RELATE', `export const Q = 'RELATE $p->favourite->$s';`],
    ['type:: cast', 'export const Q = `RETURN type::thing("story", $id)`;'],
  ];
  for (const [name, code] of refused) {
    it(`refuses ${name}`, async () => {
      assert.ok((await rules(code, CONTROLLER)).includes(QUERY));
    });
  }

  const allowed = [
    [
      'a doc comment naming a route',
      `/** \`PUT\`/\`DELETE /v1/account/favourites/{storyId}\`: SELECT * FROM story */\nexport const x = 1;`,
    ],
    ['a line comment', `// UPDATE story SET title = $t\nexport const x = 1;`],
    ['HttpStatus.CREATED', `export const s = (H: any) => H.CREATED;`],
    ['a route string', `export const r = 'DELETE /v1/account';`],
    ['req.query', `export const f = (req: any) => req.query.q;`],
    [
      'Map#delete',
      `export const f = (m: Map<string, number>) => m.delete('a');`,
    ],
    [
      'passing the database to the store',
      `export const f = (db: unknown) => readStory(db, 'x');`,
    ],
    ['English text', `export const m = 'Select a theme from the list';`],
  ];
  for (const [name, code] of allowed) {
    it(`allows ${name}`, async () => {
      assert.ok(!(await rules(code, CONTROLLER)).includes(QUERY));
    });
  }

  it('allows queries in the store', async () => {
    const code = `export const f = (db: any) => runQuery(db, 'SELECT id FROM story');`;
    assert.ok(!(await rules(code, STORE)).includes(QUERY));
  });
});

describe('file size and complexity', () => {
  const branches = Array.from(
    { length: 16 },
    (_, i) => `if (x === ${i}) return ${i};`,
  );
  const complex = `export function f(x: number) { ${branches.join(' ')} return -1; }\n`;
  const long =
    Array.from({ length: 501 }, (_, i) => `export const a${i} = ${i};`).join(
      '\n',
    ) + '\n';
  const longWithBlanksAndComments =
    Array.from(
      { length: 500 },
      (_, i) => `export const a${i} = ${i};\n\n// note`,
    ).join('\n') + '\n';

  const production = [
    'apps/api-user/src/app/probe/probe.store.ts',
    'apps/web/src/app/probe/page.tsx',
    'libs/database/src/lib/probe.ts',
    'tools/scripts/probe.mjs',
    'tools/eslint/probe.mjs',
    // Only media-worker's compat suite and dev-seed's behavioural suite are tests.
    'libs/http/src/lib/compat/probe.ts',
    'apps/media-worker/src/compat/probe.ts',
    'apps/api-user/behavioural/probe.ts',
    'libs/http/src/lib/behavioural/probe.ts',
    'apps/dev-seed/src/behavioural/probe.ts',
    'libs/http/src/lib/probe.behaviour.ts',
  ];
  for (const file of production) {
    it(`refuses a complexity of 16 and 501 lines of code in ${file}`, async () => {
      const code = file.endsWith('.mjs')
        ? complex.replace(': number', '')
        : complex;
      for (const [config, found] of Object.entries(
        await limitsBothWays(code, file),
      )) {
        assert.ok(found.includes('complexity'), config);
      }
      for (const [config, found] of Object.entries(
        await limitsBothWays(long, file),
      )) {
        assert.ok(found.includes('max-lines'), config);
      }
    });
  }

  it('counts neither blank lines nor comments', async () => {
    const file = 'libs/database/src/lib/probe.ts';
    assert.ok(
      !(await rules(longWithBlanksAndComments, file)).includes('max-lines'),
    );
  });

  const exempt = [
    'apps/api-user/src/app/probe/probe.spec.ts',
    'apps/web/src/app/probe/page.test.tsx',
    'apps/api-user/src/app/probe/probe.int-spec.ts',
    'apps/api-public-read/scale/probe.scale-spec.ts',
    'apps/media-worker/compat/probe.compat-spec.ts',
    'apps/web/e2e/probe.ts',
    'apps/web/e2e/probe.e2e.ts',
    'apps/dev-seed/behavioural/probe.behaviour.ts',
    'apps/dev-seed/behavioural/probe.developer.ts',
    'apps/dev-seed/behavioural/clerk-card.ts',
    'apps/media-worker/compat/probe-helper.ts',
    'apps/api-public-read/integration/probe.ts',
    'libs/database/integration/support/probe.ts',
    'apps/dev-seed/testing/index.ts',
    'libs/auth/src/testing.ts',
    'tools/scripts/tests/probe.test.mjs',
    'tools/scripts/tests/fixtures/probe.mjs',
  ];
  for (const file of exempt) {
    it(`exempts ${file}`, async () => {
      const code = file.endsWith('.mjs')
        ? complex.replace(': number', '')
        : complex;
      for (const body of [code, long]) {
        for (const [config, found] of Object.entries(
          await limitsBothWays(body, file),
        )) {
          assert.deepEqual(found, [], config);
        }
      }
    });
  }

  it('ignores generated output', async () => {
    for (const file of [
      'apps/web/.next/server/probe.js',
      'apps/api-user/dist/main.js',
    ]) {
      assert.equal(await eslint.isPathIgnored(join(ROOT, file)), true, file);
    }
  });
});

it('prints nothing while it lints: no warning per file for want of a project graph', async (t) => {
  const printed = [];
  for (const stream of [process.stdout, process.stderr]) {
    t.mock.method(stream, 'write', (text) => printed.push(String(text)));
  }
  await rules('export const x = 1;', CONTROLLER);
  await limitsBothWays('export const x = 1;', CONTROLLER);
  t.mock.restoreAll();
  assert.deepEqual(printed, []);
});
