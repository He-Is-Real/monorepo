#!/usr/bin/env node
// Checks dashboard definitions against the rules of the building-dashboards skill (SKILL.md beside
// this folder names each rule). Reads our OpenTofu dashboards by default, or any dashboard written
// as the plain model (`--model file.json`, the shape read-tf.mjs returns), so a dashboard built in
// another tool is held to the same rules.
//
//   node .agents/skills/building-dashboards/scripts/check.mjs [folder] [--model file.json] [--strict]
//
// Exit 1 on any error; `--strict` also fails on warnings.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readDashboards } from './read-tf.mjs';

export const LIMITS = { charts: 9, notes: 2, tableRows: 25, titleChars: 60 };
// The one table that may show more than `tableRows` rows, by its chart id: Service health's table
// of every API endpoint, one row each (DASH-5). Every other table keeps the limit.
export const UNLIMITED_TABLES = ['every-endpoint'];

// Which fields a chart may read is an allow-list: every field a query reads, in any operator, must
// be on ALLOWED (or be a column the query made itself), and nothing else is read. A new field
// needs the owner's answer first (SKILL.md, "What a chart may show").
//
// What stats group by: route, service, outcome, action, day, device type, browser, theme, search
// term, kind of request or job, the version and environment that served it, whether the
// answer was a cold start or a memory-cache read (DASH-5), and whether a website page event looked
// signed in (`user.signed_in`, yes/no: LGG-1, DASH-3; not an account, so not in PERSON).
export const GROUP_BY = [
  'event',
  'outcome',
  'action',
  'kind',
  'name',
  'job',
  'job.name',
  'task',
  'severity',
  'service.name',
  'service.version',
  'http.method',
  'http.route',
  'http.status_code',
  'error.code',
  'error.retriable',
  'rate_limit.group',
  'rate_limit.decision',
  'client.device',
  'client.browser',
  'search.q',
  'search.tags',
  'user.signed_in',
  'process.cold_start',
  'cache.hit',
  'resource.deployment.environment.name',
];
// What stats measure: time, durations, sizes and counts, and the trace that opens one request.
export const MEASURES = [
  '_time',
  'duration',
  'http.duration_ms',
  'http.request_bytes',
  'http.response_bytes',
  'job.duration_ms',
  'search.result_count',
  'deleted',
  'failed',
  'trace_id',
  'span_id',
];
// Fields a table may show one event's value of (a `project` with no `summarize` before it): what
// kind of request or job it was, how it went and how long it took, and the trace that opens it.
export const PROJECTABLE = [
  '_time',
  'trace_id',
  'span_id',
  'name',
  'kind',
  'duration',
  'event',
  'outcome',
  'severity',
  'job',
  'task',
  'service.name',
  'service.version',
  'http.method',
  'http.route',
  'http.status_code',
  'http.duration_ms',
  'error.code',
  'rate_limit.group',
  'rate_limit.decision',
];
// The plain account fields. Counting the id or email (`dcount`, `isnotempty`) is fine anywhere;
// any other read is allowed only in the two tables below (LG-14d, DASH-2).
const PERSON = ['user.id', 'user.email', 'user.role'];
// The only charts that may name an account or an IP address (DASH-2: the owner's exception to
// "never by address"), each by its id, once across all dashboards: the fields each may read
// beyond ALLOWED. `client.ip` stays refused in every other chart.
export const ACCOUNTS_TABLE = 'most-active-accounts';
export const IPS_TABLE = 'most-active-ips';
export const NAMING_TABLES = {
  [ACCOUNTS_TABLE]: [...PERSON, 'client.ip'],
  [IPS_TABLE]: [...PERSON, 'client.ip'],
};
const namingFields = (chartId) =>
  Object.hasOwn(NAMING_TABLES, chartId) ? NAMING_TABLES[chartId] : [];
export const ALLOWED = [...new Set([...GROUP_BY, ...MEASURES, ...PROJECTABLE])];
// Belt and braces: fields no chart may read, even if one were added to ALLOWED by mistake: one
// story, one address (IP or full page address), one visit or token, the text of a story, request
// or recording, and every keyed hash (a searcher's among them). The two naming tables above may
// read `client.ip` and nothing else from this list.
const NEVER = [
  'client.ip',
  'client.user_agent',
  'story.id',
  'story.slug',
  'http.path',
  'url.path',
  'url.full',
  'request.body',
  'story.body',
  'story.title',
  'story.description',
  'transcript',
  'message',
  'error.message',
  'stack_trace',
];
const isNever = (f) =>
  NEVER.includes(f) ||
  /_hash$/.test(f) ||
  /(^|\.)(body|title|text|transcript|description|caption)$/.test(f);

// APL tokens: strings, `['quoted names']`, names (dotted), numbers (with a timespan unit) and
// punctuation.
function lexApl(text) {
  const toks = [];
  let i = 0;
  const push = (t, v, start) => toks.push({ t, v, start, end: i });
  const string = () => {
    // At a quote (after any @ or h prefix). Returns the string's value.
    const verbatim = text[i - 1] === '@';
    if (text.startsWith('```', i)) {
      const close = text.indexOf('```', i + 3);
      const v = text.slice(i + 3, close === -1 ? text.length : close);
      i = close === -1 ? text.length : close + 3;
      return v;
    }
    const q = text[i++];
    let v = '';
    while (i < text.length && text[i] !== q) {
      if (text[i] === '\\' && !verbatim) {
        v += text[i + 1] ?? '';
        i += 2;
      } else v += text[i++];
    }
    i++;
    return v;
  };
  while (i < text.length) {
    const c = text[i];
    const start = i;
    let m;
    if (/\s/.test(c)) i++;
    else if (text.startsWith('//', i))
      while (i < text.length && text[i] !== '\n') i++;
    else if ((m = /^(?:[hH]?@?)(?=["'`])/.exec(text.slice(i)))) {
      i += m[0].length;
      push('str', string(), start);
    } else if ((m = /^\[\s*(?=["'])/.exec(text.slice(i)))) {
      // `['name']` (a field, or an index after a value), or a list literal `["a", "b"]`.
      const from = i;
      i += m[0].length;
      const v = string();
      const close = /^\s*\]/.exec(text.slice(i));
      if (close) {
        i += close[0].length;
        push('bname', v, start);
      } else {
        i = from + 1;
        push('p', '[', start);
      }
    } else if ((m = /^\d+(?:\.\d+)?\w*/.exec(text.slice(i)))) {
      i += m[0].length;
      push('num', m[0], start);
    } else if (
      (m = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(text.slice(i)))
    ) {
      i += m[0].length;
      push('id', m[0], start);
    } else if ((m = /^(==|!=|<=|>=|=~|!~|\.\.|=>|<>)/.exec(text.slice(i)))) {
      i += m[0].length;
      push('p', m[0], start);
    } else {
      i++;
      push('p', c, start);
    }
  }
  return toks;
}

// Splits tokens at a separator outside brackets.
function splitToks(toks, sep) {
  const out = [[]];
  let depth = 0;
  for (const k of toks) {
    if (k.t === 'p' && '([{'.includes(k.v)) depth++;
    if (k.t === 'p' && ')]}'.includes(k.v)) depth--;
    if (depth === 0 && (k.t === 'p' || k.t === 'id') && k.v === sep)
      out.push([]);
    else out.at(-1).push(k);
  }
  return out.filter((part) => part.length);
}

// `name = expr` → { name, expr }; anything else → { expr }.
function assignment(item) {
  if ((item[0]?.t === 'id' || item[0]?.t === 'bname') && item[1]?.v === '=')
    return { name: item[0].v, expr: item.slice(2) };
  return { expr: item };
}

// Words that are operators or literals, not fields.
const WORDS = new Set(
  'and or in has has_cs hasprefix hasprefix_cs hassuffix hassuffix_cs contains contains_cs startswith startswith_cs endswith endswith_cs matches regex between has_any has_all like notlike true false null'.split(
    ' ',
  ),
);
// Calls whose arguments are literals (`dynamic([…])`, `typeof(string)`, `datetime(2026-01-01)`):
// any name inside must be one of these.
const LITERAL_CALLS = new Set([
  'dynamic',
  'typeof',
  'datetime',
  'timespan',
  'guid',
]);
const LITERAL_WORDS = new Set(
  'true false null string long int real double bool decimal dynamic datetime timespan guid'.split(
    ' ',
  ),
);
// Calls that read every field of an event.
const WHOLE_ROW = new Set(['pack_all', 'bag_pack_all', 'columnifexists_all']);
// A field read as the whole argument of one of these counts people without showing one.
const COUNTING = new Set(['dcount', 'dcountif', 'isnotempty', 'isempty']);

const opensValue = (k) =>
  !k ||
  (k.t === 'p' &&
    ['(', ',', '=', '==', '!=', '<', '>', '<=', '>='].includes(k.v));
const endsValue = (k) => !k || (k.t === 'p' && [')', ','].includes(k.v));

// Whether the field from token `a` to `b` is the whole first argument of a counting call,
// directly or through `tostring(…)`.
function counted(toks, a, b) {
  const argEnd = (k) => k && k.t === 'p' && (k.v === ')' || k.v === ',');
  if (toks[a - 1]?.v === '(' && COUNTING.has(toks[a - 2]?.v))
    return argEnd(toks[b + 1]);
  return (
    toks[a - 1]?.v === '(' &&
    toks[a - 2]?.v === 'tostring' &&
    toks[b + 1]?.v === ')' &&
    toks[a - 3]?.v === '(' &&
    COUNTING.has(toks[a - 4]?.v) &&
    argEnd(toks[b + 2])
  );
}

// The fields an expression reads: `[{ field, counted }]`, plus why it cannot be read at all.
function exprReads(toks, reads, errors) {
  for (let i = 0; i < toks.length; i++) {
    const k = toks[i];
    const next = toks[i + 1];
    if (k.t === 'id' && next?.v === '(') {
      if (LITERAL_CALLS.has(k.v)) {
        let depth = 0;
        let j = i + 1;
        for (; j < toks.length; j++) {
          if (toks[j].v === '(') depth++;
          if (toks[j].v === ')' && --depth === 0) break;
          if (toks[j].t === 'id' && !LITERAL_WORDS.has(toks[j].v))
            errors.push(
              `reads ${toks[j].v} inside ${k.v}(), which holds only literals`,
            );
        }
        i = j;
      } else if (k.v === 'column_ifexists' || k.v === 'columnifexists') {
        if (toks[i + 2]?.t === 'str') {
          reads.push({ field: toks[i + 2].v, counted: false });
          i += 2;
        } else
          errors.push(
            `names the field of ${k.v}() with something other than a string`,
          );
      } else if (WHOLE_ROW.has(k.v))
        errors.push(`calls ${k.v}(), which reads every field of an event`);
      else i++;
      continue;
    }
    if (k.t === 'id' && WORDS.has(k.v)) continue;
    const index =
      k.t === 'bname' &&
      toks[i - 1] &&
      (toks[i - 1].t === 'bname' ||
        toks[i - 1].v === ')' ||
        toks[i - 1].v === ']');
    if (k.t === 'id' || (k.t === 'bname' && !index)) {
      let field = k.v;
      let j = i + 1;
      for (;;) {
        if (toks[j]?.t === 'bname') field += `.${toks[j++].v}`;
        else if (toks[j]?.v === '.' && toks[j + 1]?.t === 'id') {
          field += `.${toks[j + 1].v}`;
          j += 2;
        } else break;
      }
      reads.push({ field, counted: counted(toks, i, j - 1) });
      i = j - 1;
    } else if (k.v === '*' && (opensValue(toks[i - 1]) || endsValue(next)))
      errors.push(
        'returns every field of an event (a `*` wildcard); name each column',
      );
  }
}

/**
 * Reads an APL query into the fields it reads and the columns it makes, operator by operator.
 * Returns `{ reads: [{ field, counted }], made: [name], errors: [message] }`, where `reads` leaves
 * out the columns the query made before reading them.
 */
export function queryFields(query) {
  const reads = [];
  const made = [];
  const errors = [];
  const toks = lexApl(query);
  if (toks.some((k) => k.v === ';'))
    errors.push(
      'has more than one statement (`;`), so its fields cannot be checked',
    );
  const stages = splitToks(toks, '|').map((part) =>
    query.slice(part[0].start, part.at(-1).end),
  );
  const [source, ...ops] = stages;
  if (!/^\s*(\[\s*(['"])[^'"]+\2\s*\]|[A-Za-z_][\w-]*)\s*$/.test(source ?? ''))
    errors.push(
      'does not start with one dataset name, so its fields cannot be checked',
    );
  const read = (part) => {
    const got = [];
    exprReads(part, got, errors);
    for (const r of got) if (!made.includes(r.field)) reads.push(r);
  };
  // Column scope: an operator's expressions are read against the columns that existed before it
  // (its input), and the columns it makes join the scope only once all of them are read. So
  // `summarize ['client.os'] = count() by os = tostring(['client.os'])` still reads client.os.
  const outputs = [];
  const make = (name) => outputs.push(name);
  // `expr [asc|desc] [nulls first|last]`
  const sortKey = (item) => {
    let end = item.length;
    if (
      item[end - 1]?.t === 'id' &&
      /^(first|last)$/.test(item[end - 1].v) &&
      item[end - 2]?.v === 'nulls'
    )
      end -= 2;
    if (item[end - 1]?.t === 'id' && /^(asc|desc)$/.test(item[end - 1].v))
      end -= 1;
    return item.slice(0, end);
  };
  for (const stage of ops) {
    made.push(...outputs.splice(0));
    const [, op = '', text = ''] =
      /^\s*([A-Za-z][\w-]*)([\s\S]*)$/.exec(stage) ?? [];
    const rest = lexApl(text);
    const items = () => splitToks(rest, ',');
    switch (op) {
      case 'where':
      case 'filter':
      case 'take':
      case 'limit':
      case 'distinct':
      case 'count':
        read(rest);
        break;
      case 'extend':
      case 'project':
      case 'project-rename':
        for (const item of items()) {
          const { name, expr } = assignment(item);
          read(expr);
          if (name) make(name);
        }
        break;
      case 'project-away':
      case 'project-keep':
      case 'project-reorder':
        if (rest.some((k) => k.v === '*'))
          errors.push(`uses ${op} with a wildcard; name each column`);
        read(rest);
        break;
      case 'summarize': {
        const [aggs, by] = afterByTop(rest);
        for (const item of splitToks(aggs, ',')) {
          const { name, expr } = assignment(item);
          read(expr);
          if (name) make(name);
        }
        for (const item of splitToks(by, ',')) {
          const { name, expr } = assignment(item);
          read(expr);
          if (name) make(name);
        }
        break;
      }
      case 'order':
      case 'sort':
        for (const item of splitToks(afterByTop(rest)[1], ','))
          read(sortKey(item));
        break;
      case 'top': {
        const [count, key] = afterByTop(rest);
        read(count);
        read(sortKey(key));
        break;
      }
      case 'mv-expand':
        for (const item of items()) {
          const to = item.findIndex((k) => k.t === 'id' && k.v === 'to');
          const { name, expr } = assignment(
            to === -1 ? item : item.slice(0, to),
          );
          read(expr);
          if (name) make(name);
        }
        break;
      default:
        errors.push(
          `uses ${op || 'an operator'}; the check reads fields only through where, extend, summarize, project, project-rename, project-away, project-keep, order, sort, top, take, limit, distinct, count and mv-expand`,
        );
    }
  }
  made.push(...outputs.splice(0));
  return { reads, made, errors };
}

// Splits a summarize at its top-level `by` (not one inside a call such as `top-nested … by`).
function afterByTop(rest) {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (k.t === 'p' && '([{'.includes(k.v)) depth++;
    if (k.t === 'p' && ')]}'.includes(k.v)) depth--;
    if (depth === 0 && k.t === 'id' && k.v === 'by')
      return [rest.slice(0, i), rest.slice(i + 1)];
  }
  return [rest, []];
}

/** Why each field a chart's query reads or makes is not allowed: `[message]`. */
export function fieldProblems(query, chartId) {
  const { reads, made, errors } = queryFields(query);
  const out = [...errors];
  const naming = namingFields(chartId);
  for (const { field, counted: isCount } of reads) {
    if (naming.includes(field)) continue;
    if (field === 'client.ip')
      out.push(
        `reads client.ip; only the "${ACCOUNTS_TABLE}" and "${IPS_TABLE}" tables may name an address`,
      );
    else if (isNever(field))
      out.push(
        `reads ${field}; no chart may show one story, address, visit or token, a text field or a hash, or who searched`,
      );
    else if (PERSON.includes(field)) {
      if (!(isCount && field !== 'user.role'))
        out.push(
          `reads ${field}; only the "${ACCOUNTS_TABLE}" and "${IPS_TABLE}" tables may name accounts. Count people with dcount() instead`,
        );
    } else if (!ALLOWED.includes(field))
      out.push(
        `reads ${field}, which is not on the allowed list (ALLOWED in scripts/check.mjs); a new field needs the owner's answer first`,
      );
  }
  for (const name of made)
    if (ALLOWED.includes(name) || PERSON.includes(name) || isNever(name))
      out.push(
        `redefines ${name}; give a column the query makes a name no field has`,
      );
  return out;
}

// The aggregations of every `summarize` that give their column no name, as written.
function unnamedAggregations(query) {
  const out = [];
  for (const part of splitToks(lexApl(query), '|')) {
    if (part[0]?.v !== 'summarize') continue;
    const [aggs] = afterByTop(part.slice(1));
    for (const item of splitToks(aggs, ','))
      if (!assignment(item).name)
        out.push(query.slice(item[0].start, item.at(-1).end));
  }
  return out;
}

// Why a table's (or log stream's) columns cannot be shown as permitted, or null when they can. A
// table must aggregate (`summarize`) or show single events' values of PROJECTABLE fields only.
function rawOutput(query) {
  const toks = lexApl(query);
  const stages = splitToks(toks, '|')
    .slice(1)
    .map((part) => {
      const text = query.slice(part[0].start, part.at(-1).end);
      const [, op = '', rest = ''] = /^\s*([\w-]+)([\s\S]*)$/.exec(text) ?? [];
      return { op, rest: lexApl(rest) };
    });
  const mixed = stages.find((s) => /^(join|union|lookup)$/.test(s.op));
  if (mixed) return `uses ${mixed.op}, so its columns cannot be checked`;
  const at = stages.findIndex((s) => /^(summarize|project)/.test(s.op));
  if (at === -1)
    return 'returns raw events; summarize, or project named fields (raw events carry story ids, addresses and hashes)';
  const { op } = stages[at];
  if (op === 'summarize') return null;
  if (op !== 'project')
    return `uses ${op}, which keeps fields it does not name; summarize, or project named fields`;
  // Rows are single events: only `where`, sorting, limits and new columns may come before, and
  // every value shown (directly or through a new column) comes from PROJECTABLE.
  const made = [];
  const shown = (item) => {
    const { name, expr } = assignment(item);
    if (!expr.length || expr.some((k) => k.v === '*'))
      return `projects "${query.slice(item[0].start, item.at(-1).end)}"; name each column`;
    const reads = [];
    exprReads(expr, reads, []);
    const bad = reads.find(
      (r) => !PROJECTABLE.includes(r.field) && !made.includes(r.field),
    );
    if (bad)
      return `shows ${bad.field} from single events; a table without summarize may show only ${PROJECTABLE.join(', ')}`;
    if (name) made.push(name);
    return null;
  };
  for (const s of stages.slice(0, at)) {
    if (s.op === 'extend') {
      for (const item of splitToks(s.rest, ',')) {
        const why = shown(item);
        if (why) return why;
      }
    } else if (!/^(where|filter|order|sort|top|take|limit)$/.test(s.op))
      return `uses ${s.op || 'an operator'} before project, so its columns cannot be checked`;
  }
  for (const item of splitToks(stages[at].rest, ',')) {
    const why = shown(item);
    if (why) return why;
  }
  return null;
}

function layoutProblems(d, add) {
  const placed = d.charts.filter((c) =>
    ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(c.layout?.[k])),
  );
  for (const c of d.charts)
    if (!placed.includes(c))
      add('error', c, 'has no place in the layout (x, y, w, h)');
  // Half rows are allowed, so count in half-row cells.
  const cells = new Map();
  let bottom = 0;
  for (const c of placed) {
    const { x, y, w, h } = c.layout;
    if (x < 0 || y < 0 || w < 1 || h <= 0 || x + w > d.grid)
      add('error', c, `is outside the ${d.grid}-column grid (x ${x}, w ${w})`);
    for (let r = Math.round(y * 2); r < Math.round((y + h) * 2); r++)
      for (let col = x; col < Math.min(x + w, d.grid); col++) {
        const key = `${r}:${col}`;
        if (cells.has(key) && cells.get(key) !== c.id)
          add(
            'error',
            c,
            `overlaps "${cells.get(key)}"`,
            `overlap:${cells.get(key)}`,
          );
        cells.set(key, c.id);
      }
    bottom = Math.max(bottom, Math.round((y + h) * 2));
  }
  for (let r = 0; r < bottom; r++) {
    const filled = [...Array(d.grid).keys()].filter((col) =>
      cells.has(`${r}:${col}`),
    ).length;
    if (filled < d.grid) {
      add(
        'warning',
        null,
        `row ${r / 2} of the layout has ${d.grid - filled} empty column(s)`,
      );
      break;
    }
  }
  const rank = { Statistic: 0, Table: 2, LogStream: 2 };
  const firstTable = Math.min(
    ...placed.filter((c) => rank[c.type] === 2).map((c) => c.layout.y),
  );
  for (const c of placed)
    if (c.type === 'Statistic' && c.layout.y > firstTable)
      add(
        'warning',
        c,
        'is a headline number below a table; put headline numbers first',
      );
}

/** Returns `[{ level, dashboard, chart, where, message }]` for a list of dashboards. */
export function check(dashboards) {
  const found = [];
  const namingTables = Object.fromEntries(
    Object.keys(NAMING_TABLES).map((id) => [id, []]),
  );
  for (const d of dashboards) {
    const seen = new Set();
    const add = (level, c, message, once = message) => {
      const key = `${c?.id}|${once}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({
        level,
        dashboard: d.name,
        chart: c?.id,
        where: c?.where ?? d.source,
        message,
      });
    };
    const charts = d.charts.filter(
      (c) => c.type !== 'Note' && c.type !== 'Spacer',
    );
    const notes = d.charts.filter((c) => c.type === 'Note');

    if (!d.question || !d.question.includes('?'))
      add(
        'error',
        null,
        'the dashboard states no question it answers (its description needs one)',
      );
    if (!d.window)
      add('error', null, 'the dashboard has no default time window');
    if (d.refreshSeconds)
      add('error', null, 'auto-refresh is on; every refresh spends query time');
    if (charts.length > LIMITS.charts)
      add(
        'error',
        null,
        `${charts.length} charts; the limit is ${LIMITS.charts}. Split by question or cut`,
      );
    if (notes.length > LIMITS.notes)
      add(
        'warning',
        null,
        `${notes.length} notes; a dashboard that needs more is unclear`,
      );

    const ids = new Set();
    const titles = new Set();
    const questions = new Set();
    for (const c of d.charts) {
      if (!c.id || ids.has(c.id))
        add('error', c, 'needs an id no other chart here has');
      ids.add(c.id);
    }
    for (const c of charts) {
      const q = c.query ?? '';
      if (!c.query) add('error', c, 'has no query');
      if (q.includes('${'))
        add(
          'error',
          c,
          'has a query the checker cannot fully read (a ${…} is unresolved)',
        );
      if (!c.title) add('error', c, 'has no title');
      else {
        if (titles.has(c.title))
          add('error', c, `shares its title "${c.title}"`);
        if (c.title.length > LIMITS.titleChars)
          add(
            'warning',
            c,
            `title is ${c.title.length} characters; keep it under ${LIMITS.titleChars}`,
          );
        titles.add(c.title);
      }
      if (
        typeof c.question !== 'string' ||
        !c.question.trim().endsWith('?') ||
        c.question.length < 15
      )
        add(
          'error',
          c,
          'states no question it answers (`question`, a full sentence ending in "?")',
        );
      else if (questions.has(c.question))
        add('error', c, 'answers the same question as another chart');
      questions.add(c.question);

      if (c.type === 'Table' || c.type === 'LogStream') {
        const raw = rawOutput(q);
        if (raw) add('error', c, raw);
      }
      if (c.type === 'Table') {
        const unnamed = unnamedAggregations(q);
        if (unnamed.length)
          add(
            'error',
            c,
            `has unnamed column(s): ${unnamed[0]}. Name each with its unit (p95_ms = …)`,
          );
        if (
          !UNLIMITED_TABLES.includes(c.id) &&
          /\bsummarize\b/.test(q) &&
          !/\|\s*(top|take|limit)\s+\d+/.test(q)
        )
          add(
            'warning',
            c,
            `has no row limit; end with "top N by …" (at most ${LIMITS.tableRows})`,
          );
      } else if (!c.unit)
        add(
          'error',
          c,
          'names no unit (`unit`, such as "ms", "%", "requests")',
        );
      else if (
        !c.options?.customUnits &&
        !(c.title ?? '').toLowerCase().includes(String(c.unit).toLowerCase())
      )
        add(
          'error',
          c,
          `does not show its unit "${c.unit}" in the title or beside the number`,
        );

      if (c.type === 'Pie' || c.type === 'Gauge')
        add(
          'warning',
          c,
          `is a ${c.type}; a bar, a table or a number reads faster`,
        );
      if (c.type === 'Statistic' && !c.options?.showChart && !d.comparesWith)
        add(
          'warning',
          c,
          'is a bare number; add its trend line or a comparison with the period before',
        );
      if (
        c.options?.colorScheme &&
        c.type === 'Statistic' &&
        !c.options?.errorThreshold &&
        !c.options?.warningThreshold
      )
        add(
          'warning',
          c,
          `is coloured ${c.options.colorScheme} with no threshold; colour must mean a state`,
        );
      if (/column_ifexists\(/.test(q))
        add(
          'warning',
          c,
          'reads a field through column_ifexists(); chart only fields that arrive',
        );

      for (const problem of fieldProblems(q, c.id)) add('error', c, problem);
      if (Object.hasOwn(namingTables, c.id)) {
        namingTables[c.id].push(`${d.name}/${c.id}`);
        if (c.type !== 'Table') add('error', c, 'must be a table');
        if (!/\|\s*top\s+\d+/.test(q))
          add('error', c, 'must end with "top N by …"');
      }
    }
    layoutProblems(d, add);
  }
  for (const [id, tables] of Object.entries(namingTables))
    if (tables.length > 1)
      found.push({
        level: 'error',
        dashboard: '(all)',
        where: '',
        message: `${tables.length} tables named "${id}" name accounts or addresses (${tables.join(', ')}); one is allowed`,
      });
  return found;
}

function main(argv) {
  const strict = argv.includes('--strict');
  const m = argv.indexOf('--model');
  const dir = argv.find(
    (a, i) => !a.startsWith('--') && argv[i - 1] !== '--model',
  );
  let dashboards;
  let problems = [];
  if (m !== -1)
    dashboards = JSON.parse(readFileSync(argv[m + 1], 'utf8')).dashboards;
  else
    ({ dashboards, problems } = readDashboards(
      dir ?? 'infra/terraform/live/dev/axiom',
    ));
  const found = [
    ...problems.map((message) => ({
      level: 'error',
      dashboard: '(files)',
      where: '',
      message,
    })),
    ...check(dashboards),
  ];
  for (const f of found)
    console.log(
      `${f.level.padEnd(7)} ${f.where} ${f.dashboard}${f.chart ? ` / ${f.chart}` : ''}: ${f.message}`,
    );
  const errors = found.filter((f) => f.level === 'error').length;
  const warnings = found.length - errors;
  console.log(
    `dashboards:check: ${dashboards.length} dashboard(s), ${errors} error(s), ${warnings} warning(s)`,
  );
  process.exit(errors || (strict && warnings) ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
