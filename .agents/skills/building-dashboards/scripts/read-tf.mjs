// Reads our OpenTofu dashboard files (`dashboard-*.tf` plus the root's other `.tf` files for shared
// locals) into the plain dashboard model that check.mjs and run-queries.mjs work on. It understands
// only the HCL our dashboard files use: `locals` blocks, strings and heredocs with `${…}`, lists,
// objects, `join`, `trimspace`, `merge`, `jsonencode`, and references to `local.*` and to a dataset's
// name. Anything else becomes "unresolved", and an unresolved value anywhere in a chart is a
// problem, never dropped. A chart's `extra` must be a plain literal object (no call, condition,
// reference or `${…}` anywhere in it), so write charts as plain objects.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const UNRESOLVED = Symbol('unresolved');
const raw = (text) => ({ t: 'raw', text });

function tokenize(src) {
  const out = [];
  let i = 0;
  const push = (t, v, start) =>
    out.push({
      t,
      v,
      start,
      end: i,
      line: src.slice(0, start).split('\n').length,
    });
  while (i < src.length) {
    const c = src[i];
    const start = i;
    if (c === '\n') {
      i++;
      push('nl', '\n', start);
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === '#' || src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (src.startsWith('/*', i)) {
      i = src.indexOf('*/', i) + 2;
    } else if (src.startsWith('<<', i)) {
      const m = /^<<(-?)([A-Za-z_]\w*)\n/.exec(src.slice(i));
      if (!m) throw new Error(`bad heredoc at offset ${i}`);
      const lines = [];
      i += m[0].length;
      for (;;) {
        const eol = src.indexOf('\n', i);
        const line = src.slice(i, eol === -1 ? src.length : eol);
        i = eol === -1 ? src.length : eol;
        if (line.trim() === m[2]) break;
        if (eol === -1) throw new Error(`heredoc ${m[2]} never ends`);
        lines.push(line);
        i++;
      }
      let text = lines;
      if (m[1]) {
        const indent = Math.min(
          ...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length),
        );
        text = lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
      }
      push('str', `${text.join('\n')}\n`, start);
    } else if (c === '"') {
      let s = '';
      i++;
      while (src[i] !== '"') {
        if (i >= src.length) throw new Error('string never ends');
        if (src[i] === '\\') {
          // HCL's escapes, decoded as OpenTofu does, so a key is checked by its real spelling.
          const e = src[i + 1];
          const hex = e === 'u' ? 4 : e === 'U' ? 8 : 0;
          if (hex) {
            const code = src.slice(i + 2, i + 2 + hex);
            if (!new RegExp(`^[0-9a-fA-F]{${hex}}$`).test(code))
              throw new Error(`bad \\${e} escape`);
            s += String.fromCodePoint(parseInt(code, 16));
            i += 2 + hex;
          } else {
            s += { n: '\n', t: '\t', r: '\r' }[e] ?? e;
            i += 2;
          }
        } else if (src.startsWith('%{', i)) {
          // A template directive: keep it, so a value or key holding one is not taken as literal.
          s += '%{';
          i += 2;
        } else if (src.startsWith('${', i)) {
          let depth = 0;
          const from = i;
          do {
            if (src[i] === '{') depth++;
            if (src[i] === '}') depth--;
            i++;
          } while (depth > 0);
          s += src.slice(from, i);
        } else s += src[i++];
      }
      i++;
      push('str', s, start);
    } else if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1]))) {
      const m = /^-?[0-9]+(\.[0-9]+)?/.exec(src.slice(i));
      i += m[0].length;
      push('num', Number(m[0]), start);
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*/.exec(src.slice(i));
      i += m[0].length;
      push('id', m[0], start);
    } else {
      i++;
      push('p', c, start);
    }
  }
  return out;
}

// A parser over one token list. A value it cannot read becomes a raw node holding its source text.
function parser(src, toks) {
  let p = 0;
  const peek = () => toks[p];
  const is = (v) => peek() && peek().t === 'p' && peek().v === v;
  const skipNl = () => {
    while (peek() && peek().t === 'nl') p++;
  };
  const expect = (v) => {
    if (!is(v)) throw new Error(`expected ${v}`);
    p++;
  };

  // Skips to the end of the current entry: a newline or comma at depth 0, or the closing bracket.
  function skipEntry(from) {
    let depth = 0;
    while (p < toks.length) {
      const k = toks[p];
      if (k.t === 'p' && '{[('.includes(k.v)) depth++;
      else if (k.t === 'p' && '}])'.includes(k.v)) {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (k.t === 'nl' || (k.t === 'p' && k.v === ',')))
        break;
      p++;
    }
    return raw(src.slice(toks[from].start, toks[p - 1].end));
  }

  function entryValue() {
    const from = p;
    try {
      const v = value();
      const k = peek();
      if (!k || k.t === 'nl' || (k.t === 'p' && ',}])'.includes(k.v))) return v;
    } catch {
      // fall through: not a value this reader understands
    }
    p = from;
    return skipEntry(from);
  }

  function value() {
    const k = peek();
    if (!k) throw new Error('unexpected end');
    if (k.t === 'str' || k.t === 'num') {
      p++;
      return { t: k.t, v: k.v };
    }
    if (k.t === 'id') {
      p++;
      if (k.v === 'true' || k.v === 'false')
        return { t: 'bool', v: k.v === 'true' };
      if (k.v === 'null') return { t: 'null' };
      if (is('(')) {
        p++;
        const args = [];
        skipNl();
        while (!is(')')) {
          args.push(entryValue());
          skipNl();
          if (is(',')) p++;
          skipNl();
        }
        p++;
        return { t: 'call', name: k.v, args };
      }
      return { t: 'ref', path: k.v };
    }
    if (is('[')) {
      p++;
      const items = [];
      skipNl();
      if (peek().t === 'id' && peek().v === 'for')
        throw new Error('for expression');
      while (!is(']')) {
        items.push(entryValue());
        skipNl();
        if (is(',')) p++;
        skipNl();
      }
      p++;
      return { t: 'list', items };
    }
    if (is('{')) {
      p++;
      const entries = body('}');
      p++;
      return { t: 'obj', entries };
    }
    throw new Error(`unexpected ${k.v}`);
  }

  // `key = value` entries up to the closing token (or the end of the tokens).
  function body(close) {
    const entries = [];
    skipNl();
    while (p < toks.length && !(close && is(close))) {
      const key = peek();
      if (key.t !== 'id' && key.t !== 'str')
        throw new Error(`line ${key.line}: expected a name`);
      p++;
      if (is('=') || is(':')) p++;
      else throw new Error(`line ${key.line}: expected = after ${key.v}`);
      entries.push([key.v, entryValue(), key.line, key.t]);
      skipNl();
      if (is(',')) p++;
      skipNl();
    }
    return entries;
  }
  return { body, value, expect, at: () => p };
}

// The token range of each top-level block: `locals { … }`, `resource "type" "name" { … }`.
function blocks(toks) {
  const found = [];
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const k = toks[i];
    if (k.t === 'p' && k.v === '{') {
      if (depth === 0) {
        let h = i;
        while (h > 0 && toks[h - 1].t !== 'nl') h--;
        const head = toks.slice(h, i).map((x) => x.v);
        let d = 0;
        let j = i;
        for (; j < toks.length; j++) {
          if (toks[j].t === 'p' && toks[j].v === '{') d++;
          if (toks[j].t === 'p' && toks[j].v === '}' && --d === 0) break;
        }
        found.push({ head, inner: toks.slice(i + 1, j) });
        i = j;
        continue;
      }
      depth++;
    } else if (k.t === 'p' && k.v === '}') depth--;
  }
  return found;
}

// The expression that turns the chart list into Axiom's `charts`, whitespace removed. `extra` is
// optional. Group 1 is the list's local, group 2 says whether `extra` is merged in.
const SENT_AS =
  /^\[forcinlocal\.(\w+):merge\(\{id=c\.id,type=c\.type\},try\(\{text=c\.text\},\{\}\),try\(\{name=c\.name,query=\{apl=trimspace\(c\.apl\)\}\},\{\}\)(,try\(c\.extra,\{\}\))?,?\)\]$/;
// Keys the template sets from the list; `extra` must not override them.
const SENT_KEYS = ['id', 'type', 'name', 'text', 'query'];

const isPlainObject = (x) =>
  x !== null &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype &&
  !('raw' in x && Object.keys(x).length === 1);

// Why a parsed `extra` is not a plain literal object (`{ key = "text", n = 1, on = true }`, lists
// and objects of literals allowed), or null when it is. A function call, condition, reference or
// `${…}` could hide a key that replaces what is checked.
function notLiteral(node, at = 'extra') {
  switch (node.t) {
    case 'num':
    case 'bool':
    case 'null':
      return null;
    case 'str':
      return node.v.includes('${') ? `${at} holds a \${…}` : null;
    case 'list':
      for (const [i, item] of node.items.entries()) {
        const why = notLiteral(item, `${at}[${i}]`);
        if (why) return why;
      }
      return null;
    case 'obj':
      for (const [k, v] of node.entries) {
        const why = notLiteral(v, `${at}.${k}`);
        if (why) return why;
      }
      return null;
    case 'call':
      return `${at} calls ${node.name}()`;
    case 'ref':
      return `${at} refers to ${node.path}`;
    default:
      return `${at} is an expression the reader does not read as a literal`;
  }
}

// The path of the first object key in a chart that is not a plain name, or null. A quoted key
// holding `${…}` or `%{…}` is a template, and a dotted key (`local.k = …`) is an expression; either
// can become `query` or `apl` in OpenTofu after this reader has checked something else.
function templatedKeyAt(node, at = 'chart') {
  if (node.t === 'list') {
    for (const [i, item] of node.items.entries()) {
      const got = templatedKeyAt(item, `${at}[${i}]`);
      if (got) return got;
    }
  }
  if (node.t === 'obj')
    for (const [k, v, , kind] of node.entries) {
      if (
        (kind === 'str' && /\$\{|%\{/.test(k)) ||
        (kind === 'id' && k.includes('.'))
      )
        return `${at} has the key ${JSON.stringify(k)}`;
      const got = templatedKeyAt(v, `${at}.${k}`);
      if (got) return got;
    }
  if (node.t === 'call')
    for (const [i, arg] of node.args.entries()) {
      const got = templatedKeyAt(arg, `${at}(${i})`);
      if (got) return got;
    }
  return null;
}

// The path of the first value in an evaluated chart that the reader could not resolve, or null.
function unresolvedAt(v, at) {
  if (v === UNRESOLVED) return at;
  if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) {
      const got = unresolvedAt(x, `${at}[${i}]`);
      if (got) return got;
    }
    return null;
  }
  if (v && typeof v === 'object') {
    if (!isPlainObject(v)) return at;
    for (const [k, x] of Object.entries(v)) {
      const got = unresolvedAt(x, `${at}.${k}`);
      if (got) return got;
    }
  }
  return null;
}

/** Reads every `axiom_dashboard` in a root folder. Returns `{ dashboards, problems }`. */
export function readDashboards(dir) {
  const locals = new Map();
  const datasets = new Map();
  const resources = [];
  const problems = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.tf'))
    .sort()) {
    const src = readFileSync(join(dir, file), 'utf8');
    for (const b of blocks(tokenize(src))) {
      let entries;
      try {
        entries = parser(src, b.inner).body(null);
      } catch (e) {
        if (b.head[0] === 'locals' || b.head[1] === 'axiom_dashboard')
          problems.push(
            `${file}: cannot read a ${b.head[0]} block (${e.message})`,
          );
        continue;
      }
      if (b.head[0] === 'locals')
        for (const [k, v] of entries) locals.set(k, { v, file });
      if (b.head[0] === 'resource' && b.head[1] === 'axiom_dataset')
        datasets.set(b.head[2], entries);
      if (b.head[0] === 'resource' && b.head[1] === 'axiom_dashboard')
        resources.push({ file, key: b.head[2], entries });
    }
  }

  const memo = new Map();
  const unresolved = new Set();
  function ev(node) {
    switch (node.t) {
      case 'str':
        return node.v.replace(/\$\{([^{}]*)\}/g, (whole, expr) => {
          let got = UNRESOLVED;
          try {
            got = ev(parser(expr, tokenize(expr)).value());
          } catch {
            // left unresolved
          }
          if (typeof got === 'string' || typeof got === 'number')
            return String(got);
          unresolved.add(expr.trim());
          return whole;
        });
      case 'num':
      case 'bool':
        return node.v;
      case 'null':
        return null;
      case 'list':
        return node.items.map(ev);
      case 'obj':
        return Object.fromEntries(node.entries.map(([k, v]) => [k, ev(v)]));
      case 'ref': {
        const [head, name, attr] = node.path.split('.');
        if (head === 'local' && locals.has(name)) {
          if (!memo.has(name)) memo.set(name, ev(locals.get(name).v));
          return memo.get(name);
        }
        if (head === 'axiom_dataset' && datasets.has(name)) {
          const hit = datasets.get(name).find(([k]) => k === attr);
          if (hit) return ev(hit[1]);
        }
        return UNRESOLVED;
      }
      case 'call': {
        const a = node.args.map(ev);
        if (node.name === 'trimspace' && typeof a[0] === 'string')
          return a[0].trim();
        if (node.name === 'join' && Array.isArray(a[1])) return a[1].join(a[0]);
        if (node.name === 'jsonencode') return a[0];
        if (node.name === 'merge')
          return a.every(isPlainObject) ? Object.assign({}, ...a) : UNRESOLVED;
        return UNRESOLVED;
      }
      default:
        return { raw: node.text };
    }
  }

  const dashboards = resources.map(({ file, key, entries }) => {
    const top = Object.fromEntries(entries.map(([k, v]) => [k, ev(v)]));
    const doc =
      top.dashboard && typeof top.dashboard === 'object' ? top.dashboard : {};
    // The charts are checked from the local list, so the resource must send that list to Axiom
    // through the one template the reader knows, and nothing else.
    const sent = typeof doc.charts?.raw === 'string' ? doc.charts.raw : '';
    const from = SENT_AS.exec(sent.replace(/\s+/g, ''));
    if (!from)
      problems.push(
        `${file}: dashboard "${key}" does not build its charts with the template in references/axiom.md ("The resource"), so the checked list may not be what Axiom gets`,
      );
    const list = from && locals.has(from[1]) ? ev(locals.get(from[1]).v) : null;
    if (from && !Array.isArray(list))
      problems.push(
        `${file}: cannot find the chart list of dashboard "${key}"`,
      );
    // Every chart is a plain object in a plain list, `extra` is a literal, and every value in a
    // chart resolves: anything else could send Axiom what is not checked.
    const node = from ? locals.get(from[1])?.v : undefined;
    if (node && node.t !== 'list')
      problems.push(
        `${file}: the chart list of dashboard "${key}" is not a plain list ([ { … }, … ])`,
      );
    for (const [i, item] of (node?.t === 'list' ? node.items : []).entries()) {
      const label = `${file}: chart ${i + 1} of dashboard "${key}"`;
      if (item.t !== 'obj') {
        problems.push(`${label} is not a plain object ({ id = …, … })`);
        continue;
      }
      const keyAt = templatedKeyAt(item);
      if (keyAt)
        problems.push(
          `${label} has an object key that is not a plain name (${keyAt}); write every key as a plain name`,
        );
      const extra = item.entries.find(([k]) => k === 'extra')?.[1];
      if (!extra) continue;
      const why =
        extra.t === 'obj'
          ? notLiteral(extra)
          : (notLiteral(extra) ?? 'extra is not an object');
      if (why)
        problems.push(
          `${label} has an extra that is not a plain literal object (${why})`,
        );
    }
    if (Array.isArray(list))
      for (const [i, c] of list.entries()) {
        const id = isPlainObject(c) && typeof c.id === 'string' ? c.id : i + 1;
        const where = unresolvedAt(c, 'chart');
        if (where)
          problems.push(
            `${file}: chart "${id}" of dashboard "${key}" has a value the reader cannot resolve (${where}); write it as a literal`,
          );
        if (from?.[2] && isPlainObject(c?.extra)) {
          const bad = Object.keys(c.extra).find((k) => SENT_KEYS.includes(k));
          if (bad)
            problems.push(
              `${file}: chart "${id}" of dashboard "${key}" sets ${bad} in extra, which would replace what is checked`,
            );
        }
      }
    const items = from ? locals.get(from[1])?.v.items : undefined;
    const charts = (Array.isArray(list) ? list : []).map((c, i) => {
      const {
        id,
        type,
        name,
        text,
        question,
        unit,
        apl,
        x,
        y,
        w,
        h,
        extra,
        ...rest
      } = isPlainObject(c) ? c : {};
      return {
        id,
        type,
        title: name,
        text,
        question,
        unit,
        query: typeof apl === 'string' ? apl.trim() : undefined,
        layout: { x, y, w, h },
        options: {
          ...(isPlainObject(extra) ? extra : {}),
          ...rest,
        },
        where: `${file}:${items?.[i]?.entries?.[0]?.[2] ?? '?'}`,
      };
    });
    return {
      source: file,
      key,
      name: typeof doc.name === 'string' ? doc.name : key,
      question:
        typeof doc.description === 'string' ? doc.description : undefined,
      window:
        typeof doc.timeWindowStart === 'string'
          ? doc.timeWindowStart
          : undefined,
      refreshSeconds: doc.refreshTime,
      comparesWith: doc.against,
      grid: 12,
      charts,
    };
  });
  for (const u of unresolved)
    problems.push(`unresolved \${${u}} in a dashboard string`);
  return { dashboards, problems };
}
