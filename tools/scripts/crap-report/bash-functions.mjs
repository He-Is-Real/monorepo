// The bash scripts the report scores, and each one's functions with their complexity and their
// own commands, from shfmt's syntax tree (see ../crap-report.mjs, "Bash").
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * The bash in scope: folders (ending in /) and files, each with the path it is installed at,
 * where a trace may name it by that path. A folder holds every shell script in it (a `.sh` name
 * or a `#!` line naming bash or sh), not those in folders inside it. Another script joins by
 * adding its path here.
 */
export const BASH_SCOPE = [
  {
    path: 'infra/worker-os/rootfs/usr/libexec/worker-os/',
    installed: '/usr/libexec/worker-os/',
  },
  { path: 'infra/worker-os/rootfs/usr/bin/', installed: '/usr/bin/' },
  {
    path: 'infra/worker-os/rootfs/etc/profile.d/',
    installed: '/etc/profile.d/',
  },
  {
    path: 'apps/media-worker/image/start.sh',
    installed: '/usr/local/bin/media-worker',
  },
  { path: 'tools/scripts/worker-os-changed.sh' },
];

const isShell = (path) =>
  path.endsWith('.sh') ||
  /^#!\s*\S*\/(?:env\s+)?(?:bash|sh)\b/.test(
    readFileSync(path, 'utf8').split('\n', 1)[0],
  );

/** The repository paths of the scripts in scope, sorted. */
export function bashFiles(root = repo, scope = BASH_SCOPE) {
  const files = [];
  for (const { path } of scope) {
    if (!path.endsWith('/')) {
      files.push(path);
      continue;
    }
    for (const name of readdirSync(join(root, path))) {
      const file = join(root, path, name);
      if (statSync(file).isFile() && isShell(file)) files.push(path + name);
    }
  }
  return files.sort();
}

/** A trace's path for a script (absolute in the checkout, or where it is installed) → its repository path, or null. */
export function repoPath(traced, files, root = repo, scope = BASH_SCOPE) {
  const prefix = root.endsWith('/') ? root : `${root}/`;
  if (traced.startsWith(prefix)) {
    const path = traced.slice(prefix.length);
    return files.includes(path) ? path : null;
  }
  for (const { path, installed } of scope) {
    if (!installed) continue;
    const at = installed.endsWith('/')
      ? traced.startsWith(installed) && path + traced.slice(installed.length)
      : traced === installed && path;
    if (at && files.includes(at)) return at;
  }
  return null;
}

/** Whether shfmt runs here. */
export const hasShfmt = () =>
  spawnSync('shfmt', ['--version'], { encoding: 'utf8' }).status === 0;

/** A script's text → shfmt's syntax tree (typed JSON), parsed as bash. Throws on a syntax error. */
export function bashTree(text) {
  const r = spawnSync('shfmt', ['--to-json', '-ln', 'bash'], {
    input: text,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`shfmt: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

// shfmt positions: 1-based lines and columns. Locations here use 0-based columns, as Istanbul's.
const point = (p) => ({ line: p.Line, column: p.Col - 1 });

/** A word's text when it is literal (plain, '…' or "…" without expansions), else null. */
function literal(word) {
  let text = '';
  for (const part of word?.Parts ?? []) {
    if (part.Type === 'Lit' || part.Type === 'SglQuoted') {
      text += part.Value;
    } else if (part.Type === 'DblQuoted') {
      const inner = literal(part);
      if (inner === null) return null;
      text += inner;
    } else {
      return null;
    }
  }
  return text;
}

/** A simple command's name as the trace shows it: its first word, else its first assignment's variable; null when it is not literal; undefined when it has neither. */
function commandName(cmd) {
  if (cmd.Args?.length) return literal(cmd.Args[0]);
  if (cmd.Assigns?.length) return cmd.Assigns[0].Name.Value;
  return undefined;
}

const BRANCHING_OPS = new Set(['&&', '||']);
const isCatchAll = (item) =>
  item.Patterns.some(
    (p) =>
      p.Parts?.length === 1 &&
      p.Parts[0].Type === 'Lit' &&
      p.Parts[0].Value === '*',
  );

const branchingOp = (node) => (BRANCHING_OPS.has(node.Op) ? 1 : 0);
/** The name the trace shows for each kind of node that is a command. */
const COMMAND_NAMES = new Map([
  ['CallExpr', commandName],
  ['DeclClause', (node) => node.Variant.Value],
  ['TestClause', () => '[['],
  ['ArithmCmd', () => '(('],
  ['LetClause', () => 'let'],
]);
/** The branch points each kind of node adds (the counting rule in crap-report.mjs, "Bash"). */
const BRANCH_POINTS = new Map([
  ['IfClause', (node) => (node.Cond?.length ? 1 : 0)],
  ['WhileClause', () => 1],
  ['ForClause', () => 1],
  ['CaseClause', (node) => node.Items.filter((i) => !isCatchAll(i)).length],
  ['BinaryCmd', branchingOp],
  ['BinaryTest', branchingOp],
  ['BinaryArithm', (node) => (node.Op === '?' ? 1 : branchingOp(node))],
]);
const SUBSTITUTIONS = new Set(['CmdSubst', 'ProcSubst']);
/** An object of the tree, not a position ({ Offset, Line, Col }) or a plain value. */
const isTreeNode = (node) =>
  Boolean(node) && typeof node === 'object' && node.Line === undefined;

/**
 * A script's syntax tree → { functions, commands }.
 * functions: { file, name, complexity, loc }, the "script body" first, then each bash function,
 * named "Bash function 'outer.inner'" by the functions it is defined in.
 * commands: { loc, name, assign, fn, inSubstitution } for each command the trace can show, fn being the
 * plain name of the function it is in ("" for the script body).
 */
export function bashFunctions(tree, file) {
  const body = {
    file,
    name: 'Bash script body',
    complexity: 1,
    loc: { start: { line: 1, column: 0 }, end: point(tree.End) },
    plain: '',
    path: '',
  };
  const functions = [body];
  const commands = [];
  const command = (node, name, ctx) => {
    if (name === undefined) return;
    commands.push({
      loc: { start: point(node.Pos), end: point(ctx.stmtEnd ?? node.End) },
      name,
      // Only an assignment-only simple command traces as an assignment.
      assign: node.Type === 'CallExpr' && !node.Args?.length,
      fn: ctx.fn.plain,
      inSubstitution: ctx.inSubstitution,
    });
  };
  const visitFunction = (node, ctx) => {
    const plain = node.Name.Value;
    const path = ctx.fn.path ? `${ctx.fn.path}.${plain}` : plain;
    const fn = {
      file,
      name: `Bash function '${path}'`,
      complexity: 1,
      loc: { start: point(node.Pos), end: point(node.End) },
      plain,
      path,
    };
    functions.push(fn);
    visit(node.Body, { fn, inSubstitution: false }, 'Body');
  };
  // A statement: its end holds its redirections and here-documents.
  const visitStatement = (node, ctx) => {
    visit(node.Cmd, { ...ctx, stmtEnd: node.End }, 'Cmd');
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'Cmd') visit(v, ctx, k);
    }
  };
  // A node that is neither a statement nor a function: a command, a branch point, or neither.
  const visitOther = (node, type, ctx) => {
    const named = COMMAND_NAMES.get(type);
    if (named) command(node, named(node), ctx);
    ctx.fn.complexity += BRANCH_POINTS.get(type)?.(node) ?? 0;
    const inner = {
      ...ctx,
      stmtEnd: undefined,
      inSubstitution: ctx.inSubstitution || SUBSTITUTIONS.has(type),
    };
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') visit(v, inner, k);
    }
  };
  const visit = (node, ctx, key) => {
    if (Array.isArray(node)) {
      for (const n of node) visit(n, ctx, key);
      return;
    }
    if (!isTreeNode(node)) return;
    // Else holds the elif or else, an IfClause without its Type.
    const type = node.Type ?? (key === 'Else' ? 'IfClause' : undefined);
    if (type === undefined && node.Cmd !== undefined) visitStatement(node, ctx);
    else if (type === 'FuncDecl') visitFunction(node, ctx);
    else visitOther(node, type, ctx);
  };
  visit(tree.Stmts ?? [], { fn: body, inSubstitution: false }, 'Stmts');
  return {
    functions: functions.map(({ file, name, complexity, loc }) => ({
      file,
      name,
      complexity,
      loc,
    })),
    commands,
  };
}

/** Every script in scope → { functions, commands: file → commands }. */
export function bashComplexities(root = repo, files = bashFiles(root)) {
  const functions = [];
  const commands = new Map();
  for (const file of files) {
    const found = bashFunctions(
      bashTree(readFileSync(join(root, file), 'utf8')),
      file,
    );
    functions.push(...found.functions);
    commands.set(file, found.commands);
  }
  return { functions, commands };
}

/** Whether a repository path is in scope by its place (a file in a folder of the scope, or a file named there). */
export const inScope = (path, scope = BASH_SCOPE) =>
  scope.some((s) =>
    s.path.endsWith('/')
      ? path.startsWith(s.path) && !path.slice(s.path.length).includes('/')
      : path === s.path,
  );

/** The base reader for bash (see changes.mjs): a script in scope's functions on the base, or null when shfmt cannot parse it. */
export const bashBase = async (oldPath, text) => {
  if (!inScope(oldPath)) return null;
  try {
    return bashFunctions(bashTree(text()), oldPath).functions;
  } catch {
    return null;
  }
};
