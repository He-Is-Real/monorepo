#!/usr/bin/env node
// Tests and the behaviours they prove. Run by `pnpm docs:check` with the same arguments; plain
// Node plus the workspace's TypeScript compiler (to parse test files). The rules are WORK-029 and WORK-030 in docs/process/working-agreements.md.
//
//   node tools/scripts/test-links.mjs [--root <dir>] [--base <git ref>] [--untested <AREA>]
//
// Reads every test written for Vitest, Jest, Playwright (site and dev behavioural suite) and
// Node's runner. A test's id is its file plus its full name (describe names and its own, joined
// by " › "); a test proves the behaviours whose ids end its name, or a describe name above it,
// in brackets: "… (REQ-SAV-001, REQ-SHR-029)". Fails on an unknown or removed behaviour id, on
// two tests with one id, and with --base on a behaviour line added since the merge base that no
// test names (unless planned or in NO_TEST below). Untested older lines are only counted.
// Prints per-area counts; --untested <AREA> lists that area's behaviours with no test. With
// TEST_LINKS_REPORT_DIR set (CI does), the full detail is written there as behaviour-coverage.md
// and behaviour-coverage.json, which CI keeps as the run's "behaviour-coverage" artifact; the run
// summary gets the counts only. Nothing is written into the repo.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// New behaviour lines no machine can test, each with its reason (register row TEST-LINKS). The
// reviewer sees every addition here in the pull request.
const NO_TEST = new Map([
  // ['REQ-XXX-000', 'what the reason is'],
]);

const BEHAVIOURS = 'docs/product/behaviour';
const TEST_FILE =
  /\.(?:spec|int-spec|compat-spec|scale-spec|test|e2e|behaviour|developer)\.(?:[cm]?[jt]sx?)$/;
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out-tsc',
  'coverage',
  'tmp',
]);
const REQ = /\bREQ-[A-Z]{2,4}-\d{3}\b/g;
const RULE =
  /^- \*\*(REQ-([A-Z]{2,4})-\d{3})\*\* (.+?)( \(planned\))?(?: \[[A-Za-z0-9.-]+\])?$/;

const args = process.argv.slice(2);
const opt = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const root = opt('--root') ?? fileURLToPath(new URL('../..', import.meta.url));
const base = opt('--base');
const untested = opt('--untested')?.toUpperCase();
const errors = [];
const fail = (where, msg) => errors.push(`${where}: ${msg}`);
const read = (rel) =>
  readFileSync(join(root, rel), 'utf8').replace(/\r\n?/g, '\n');
const git = (...a) =>
  execFileSync('git', ['-C', root, ...a], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

// --- Behaviour lines --------------------------------------------------------------------------
const parseBehaviours = (files, text) => {
  const lines = new Map(); // id -> { area, text, planned, where }
  const next = new Map(); // area -> "Next id" number
  for (const file of files) {
    let fence = false;
    text(file)
      .split('\n')
      .forEach((l, i) => {
        if (/^\s*(```|~~~)/.test(l)) fence = !fence;
        const n = !fence && l.match(/^Next id: REQ-([A-Z]{2,4})-(\d+)\s*$/);
        if (n) next.set(n[1], Number(n[2]));
        const m = !fence && l.match(RULE);
        if (m)
          lines.set(m[1], {
            area: m[2],
            text: m[3],
            planned: Boolean(m[4]),
            where: `${file}:${i + 1}`,
          });
      });
  }
  return { lines, next };
};
const mdIn = (rel) =>
  existsSync(join(root, rel))
    ? readdirSync(join(root, rel))
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => `${rel}/${f}`)
    : [];
const { lines: behaviours, next } = parseBehaviours(
  [...mdIn(BEHAVIOURS), 'docs/system/direction.md'].filter((f) =>
    existsSync(join(root, f)),
  ),
  read,
);
// Direction lines may be named but are not promises a test proves, so they are not counted.
const counted = [...behaviours].filter(([id]) => !id.startsWith('REQ-DIR-'));

// --- Test files -------------------------------------------------------------------------------
const walk = (rel) =>
  readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory())
      return e.name.startsWith('.') || SKIP_DIRS.has(e.name) ? [] : walk(p);
    return [p];
  });
let files;
try {
  files = git('ls-files').split('\n');
} catch {
  files = walk('');
}
files = files.filter(
  (f) =>
    TEST_FILE.test(f) &&
    !/(^|\/)(fixtures|node_modules)\//.test(f) &&
    existsSync(join(root, f)) &&
    statSync(join(root, f)).isFile(),
);

// Test calls, found by parsing each file with the TypeScript compiler: describe/it/test with a
// string or template name, also with .only/.skip/.fixme/.concurrent and the like, Playwright's
// test.describe(.serial) and .each tables (it.each<[A, B]>(table)('…'), it.each`table`('…')).
// test.step and test.skip(condition, …) are not tests. A template name keeps its ${…} as written.
const MODIFIERS = new Set([
  'only',
  'skip',
  'fixme',
  'fail',
  'serial',
  'parallel',
  'concurrent',
  'todo',
  'describe',
]);
const kindOf = (file) =>
  file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : /\.[cm]?ts$/.test(file)
      ? ts.ScriptKind.TS
      : file.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
// ['test', 'describe', 'serial'] for test.describe.serial; undefined for anything else.
const chain = (e) => {
  const names = [];
  while (ts.isPropertyAccessExpression(e)) {
    names.unshift(e.name.text);
    e = e.expression;
  }
  return ts.isIdentifier(e) ? [e.text, ...names] : undefined;
};
// The name a test or describe call is given: a string, or a template literal's source text.
const nameArg = (arg, src, sf) => {
  if (!arg) return undefined;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
    return arg.text;
  return ts.isTemplateExpression(arg)
    ? src.slice(arg.getStart(sf) + 1, arg.end - 1)
    : undefined;
};
// A call that declares a test (`it`, `test.only`, `test.each(…)(…)`) or a group of them
// (`describe`, `test.describe.serial`): its name and whether it is a group; undefined otherwise.
const testCall = (node, src, sf) => {
  let callee = node.expression;
  const each =
    ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee);
  if (each)
    callee = ts.isCallExpression(callee) ? callee.expression : callee.tag;
  const names = chain(callee);
  if (!names || (each && names.at(-1) !== 'each')) return undefined;
  const mods = each ? names.slice(1, -1) : names.slice(1);
  const name = nameArg(node.arguments[0], src, sf);
  if (
    name === undefined ||
    !['test', 'it', 'describe'].includes(names[0]) ||
    !mods.every((m) => MODIFIERS.has(m))
  )
    return undefined;
  return { name, group: names[0] === 'describe' || mods.includes('describe') };
};
const testsIn = (file) => {
  const src = read(file);
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    kindOf(file),
  );
  const groups = [];
  const found = [];
  const visit = (node) => {
    const call = ts.isCallExpression(node)
      ? testCall(node, src, sf)
      : undefined;
    if (call?.group) groups.push(call.name);
    else if (call) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      found.push({ names: [...groups, call.name], line });
    }
    ts.forEachChild(node, visit);
    if (call?.group) groups.pop();
  };
  visit(sf);
  return found;
};

// --- Links ------------------------------------------------------------------------------------
const tests = []; // { file, name, line, ids }
const linked = new Map(); // behaviour id -> test ids
for (const file of files) {
  const seen = new Map();
  for (const t of testsIn(file)) {
    const name = t.names.join(' › ');
    const where = `${file}:${t.line}`;
    if (seen.has(name))
      fail(
        where,
        `two tests with the id "${file} › ${name}" (also line ${seen.get(name)}); rename one`,
      );
    seen.set(name, t.line);
    const ids = new Set();
    for (const part of t.names) {
      const end = part.match(/\(([^()]*)\)\s*$/);
      const inEnd = new Set(end?.[1].match(REQ) ?? []);
      for (const id of part.match(REQ) ?? []) {
        if (!inEnd.has(id))
          fail(
            where,
            `${id} is not in the brackets at the end of the name; write it as "… (${id})"`,
          );
        ids.add(id);
      }
    }
    for (const id of ids) {
      if (!behaviours.has(id)) {
        const [, area, num] = id.match(/^REQ-([A-Z]+)-(\d+)$/);
        fail(
          where,
          next.has(area) && Number(num) < next.get(area)
            ? `${id} was removed from the behaviour files; name the behaviour this test proves now, or none`
            : `${id} is no behaviour id in ${BEHAVIOURS}; fix the id`,
        );
      }
      linked.set(id, [...(linked.get(id) ?? []), `${file} › ${name}`]);
    }
    tests.push({ file, name, ids });
  }
}

// --- New behaviour lines since --base ---------------------------------------------------------
if (base) {
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  const baseFiles = git('ls-tree', '--name-only', mergeBase, `${BEHAVIOURS}/`)
    .split('\n')
    .filter((f) => f.endsWith('.md'));
  const before = parseBehaviours(baseFiles, (f) =>
    git('show', `${mergeBase}:${f}`),
  ).lines;
  for (const [id, b] of counted)
    if (!before.has(id) && !b.planned && !NO_TEST.has(id) && !linked.has(id))
      fail(
        b.where,
        `${id} is a new behaviour line and no test names it; end the name of the test that proves it with "(${id})", mark the line planned, or, when no machine can test it, add it to NO_TEST in tools/scripts/test-links.mjs with its reason`,
      );
}

// --- Report -----------------------------------------------------------------------------------
const areas = new Map(); // area -> { lines, tested, tests }
for (const [id, b] of counted) {
  const a = areas.get(b.area) ?? { lines: 0, tested: 0, tests: 0 };
  a.lines++;
  if (linked.has(id)) {
    a.tested++;
    a.tests += linked.get(id).length;
  }
  areas.set(b.area, a);
}
const named = tests.filter((t) => t.ids.size).length;
const pad = (s, n) => String(s).padEnd(n);
const out = [];
if (untested) {
  if (!areas.has(untested))
    fail(
      '--untested',
      `no behaviour area ${untested}; areas: ${[...areas.keys()].sort().join(', ')}`,
    );
  for (const [id, b] of counted)
    if (b.area === untested && !linked.has(id))
      out.push(`${id}${b.planned ? ' (planned)' : ''} ${b.text}`);
  out.push(
    `test links: ${out.length} behaviour(s) in ${untested} have no test naming them`,
  );
} else {
  out.push(
    `test links: ${tests.length} tests in ${files.length} files, ${named} name a behaviour`,
    `${pad('Area', 6)}${pad('Lines', 7)}${pad('Tested', 8)}Tests`,
  );
  const total = { lines: 0, tested: 0, tests: 0 };
  for (const [area, a] of [...areas].sort()) {
    out.push(`${pad(area, 6)}${pad(a.lines, 7)}${pad(a.tested, 8)}${a.tests}`);
    for (const k in total) total[k] += a[k];
  }
  out.push(
    `${pad('All', 6)}${pad(total.lines, 7)}${pad(total.tested, 8)}${total.tests}`,
    'Lines: behaviour lines (planned too). Untested ones in one area: pnpm docs:check --untested <AREA>',
  );
}
console.log(out.join('\n'));

if (!untested) {
  // A table cell: its backslashes and pipes escaped, so a `\|` in the text can't end the cell.
  const cell = (s) => s.replace(/[\\|]/g, '\\$&');
  const reportDir = process.env.TEST_LINKS_REPORT_DIR;
  if (reportDir) {
    mkdirSync(reportDir, { recursive: true });
    const md = [
      '# Tests and the behaviours they prove',
      '',
      '```',
      ...out,
      '```',
      '',
      '| Behaviour | Line | Tests naming it |',
      '| --- | --- | --- |',
      ...counted.map(
        ([id, b]) =>
          `| ${id}${b.planned ? ' (planned)' : ''} | ${cell(b.text.slice(0, 120))} | ${
            linked.has(id) ? linked.get(id).map(cell).join('<br>') : '**none**'
          } |`,
      ),
      '',
    ];
    writeFileSync(join(reportDir, 'behaviour-coverage.md'), md.join('\n'));
    const json = {
      commit: process.env.GITHUB_SHA ?? null,
      behaviours: counted.map(([id, b]) => ({
        id,
        area: id.split('-')[1],
        planned: Boolean(b.planned),
        text: b.text,
        tests: linked.get(id) ?? [],
      })),
    };
    writeFileSync(
      join(reportDir, 'behaviour-coverage.json'),
      JSON.stringify(json, null, 2) + '\n',
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '## Tests and the behaviours they prove',
        '',
        '```',
        ...out,
        '```',
        '',
        "Every behaviour and the tests naming it: the run's `behaviour-coverage` artifact.",
        '',
      ].join('\n'),
    );
}

if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(
    `test links: ${errors.length} problem(s); the rule is in docs/process/working-agreements.md`,
  );
  process.exit(1);
}
