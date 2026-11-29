#!/usr/bin/env node
// Tests and the behaviours they prove. Run by `pnpm docs:check` with the same arguments; plain
// Node, no dependencies. The rules are WORK-029 and WORK-030 in docs/process/working-agreements.md.
//
//   node tools/scripts/test-links.mjs [--root <dir>] [--base <git ref>] [--untested <AREA>]
//
// Reads every test written for Vitest, Jest, Playwright (site and dev behavioural suite) and
// Node's runner. A test's id is its file plus its full name (describe names and its own, joined
// by " › "); a test proves the behaviours whose ids end its name, or a describe name above it,
// in brackets: "… (REQ-SAV-001, REQ-SHR-029)". Fails on an unknown or removed behaviour id, on
// two tests with one id, and with --base on a behaviour line added since the merge base that no
// test names (unless planned or in NO_TEST below). Untested older lines are only counted.
// Prints per-area counts; --untested <AREA> lists that area's behaviours with no test. In
// GitHub Actions the full table goes to the run summary ($GITHUB_STEP_SUMMARY), never a file here.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

// The source with comments, strings, templates and regular expressions blanked to spaces (their
// delimiters kept), so calls and brackets can be found by position; `ends` maps each string's
// opening quote to its closing one. A quote whose string would cross a line end is plain text (an
// apostrophe in JSX), not a string. Code inside a template's ${…} is scanned for its own strings.
const mask = (src) => {
  const ends = new Map();
  const comments = [];
  // Scans code from i; inside ${…} (inner) it returns at the "}" that closes it.
  const code = (i, inner) => {
    let prev = ''; // the last code character before i
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      const d = src[i + 1];
      let j = i + 1;
      if (c === '/' && (d === '/' || d === '*')) {
        const e = src.indexOf(d === '/' ? '\n' : '*/', i + 2);
        j = e < 0 ? src.length : d === '/' ? e : e + 2;
        comments.push([i, j]);
        i = j;
        continue;
      }
      if (c === "'" || c === '"') {
        while (j < src.length && src[j] !== c && src[j] !== '\n')
          j += src[j] === '\\' ? 2 : 1;
        if (src[j] !== c) j = i - 1;
      } else if (c === '`') {
        while (j < src.length && src[j] !== '`')
          if (src[j] === '\\') j += 2;
          else if (src[j] === '$' && src[j + 1] === '{')
            j = code(j + 2, true) + 1;
          else j++;
      } else if (
        c === '/' &&
        (prev === '' ||
          '(,=:[!&|?{};+-*%<>~^'.includes(prev) ||
          /\b(return|typeof|case)\s*$/.test(src.slice(Math.max(0, i - 8), i)))
      ) {
        let cls = false;
        while (j < src.length && src[j] !== '\n' && (cls || src[j] !== '/')) {
          if (src[j] === '\\') j++;
          else if (src[j] === '[') cls = true;
          else if (src[j] === ']') cls = false;
          j++;
        }
      } else {
        if (inner && c === '{') depth++;
        if (inner && c === '}' && depth-- === 0) return i;
        j = i - 1;
      }
      if (j >= i) {
        ends.set(i, j);
        i = j + 1;
      } else i++;
      if (!/\s/.test(c)) prev = c;
    }
    return src.length;
  };
  code(0, false);
  const out = src.split('');
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  for (const [a, b] of ends) blank(a + 1, b);
  for (const [a, b] of comments) blank(a, b);
  return { m: out.join(''), ends };
};
// The index after the bracket matching the one at `i` in masked text.
const close = (m, i) => {
  const open = m[i];
  const shut = { '(': ')', '[': ']', '{': '}' }[open];
  let depth = 0;
  for (let k = i; k < m.length; k++) {
    if (m[k] === open) depth++;
    else if (m[k] === shut && --depth === 0) return k + 1;
  }
  return m.length;
};
// The value of the string literal starting at `i`: quoted strings unescaped, templates as written.
const literal = (src, ends, i) => {
  const raw = src.slice(i + 1, ends.get(i));
  return src[i] === '`'
    ? raw
    : raw.replace(/\\(u\{[\da-f]+\}|u[\da-f]{4}|.)/gi, (_, e) =>
        e[0] === 'u'
          ? String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ''), 16))
          : e,
      );
};

// test/it/describe calls whose first argument is a string: test('…'), it.each([...])('…'),
// test.describe.serial('…'), test.skip('…'). test.step and test.skip(condition, …) are not tests.
const CALL =
  /(?<![\w$.])(test|it|describe)((?:\.(?:only|skip|fixme|fail|serial|parallel|concurrent|todo|describe|each))*)\s*\(/g;
const testsIn = (file) => {
  const src = read(file);
  const { m, ends } = mask(src);
  const groups = []; // { name, end }
  const found = [];
  for (const call of m.matchAll(CALL)) {
    let at = call.index + call[0].length - 1; // the "(" of the call
    if (call[2].endsWith('.each')) {
      at = close(m, at);
      while (/\s/.test(m[at])) at++;
      if (m[at] !== '(') continue;
    }
    let s = at + 1;
    while (/\s/.test(m[s])) s++;
    if (!`'"\``.includes(src[s])) continue;
    while (groups.length && groups.at(-1).end <= call.index) groups.pop();
    const name = literal(src, ends, s);
    const line = src.slice(0, call.index).split('\n').length;
    if (call[1] === 'describe' || call[2].includes('.describe'))
      groups.push({ name, end: close(m, at) });
    else found.push({ names: [...groups.map((g) => g.name), name], line });
  }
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

if (process.env.GITHUB_STEP_SUMMARY && !untested) {
  const cell = (s) => s.replace(/\|/g, '\\|');
  const md = [
    '## Tests and the behaviours they prove',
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
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n'));
}

if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(
    `test links: ${errors.length} problem(s); the rule is in docs/process/working-agreements.md`,
  );
  process.exit(1);
}
