// How docs-check reads the reference's text: line endings, code spans and quotes, fenced code
// blocks, words and sentences, the register table and the "Next id:" line. Shared by the checks on
// the current files and the checks against the merge base.

export const REGISTER = 'docs/decisions/register.md';
export const RULE_ID = String.raw`(?:REQ-[A-Z]{2,4}-\d{3}|WORK-\d{3})`;

export const lf = (text) => text.replace(/\r\n?/g, '\n');
export const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;
// Text outside "quotes" and code spans (any number of backticks), where the banned words apply.
export const plain = (s) =>
  s
    .replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '``')
    .replace(/"[^"]*"|“[^”]*”/g, '""');
export const sentences = (s) =>
  Math.max(
    1,
    (
      plain(s)
        .replace(/\b(e\.g|i\.e|etc)\./g, '$1')
        .match(/[.!?](?=\s|$)/g) ?? []
    ).length,
  );

// For each line, whether it is inside a fenced code block (the fence lines included). A fence
// opens on three or more backticks or tildes plus an info string without backticks (so ```x``` is
// inline code), and closes on a line that is only a fence of the same character, at least as long.
export const fenced = (lines) => {
  let fence = null;
  return lines.map((l) => {
    if (fence) {
      const c = l.match(/^\s*(`{3,}|~{3,}) *$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length)
        fence = null;
      return true;
    }
    const o = l.match(/^\s*(`{3,}|~{3,})[^`]*$/);
    if (o) fence = o[1];
    return Boolean(o);
  });
};

export const termFile = (f) =>
  f === 'docs/product/glossary.md' || f === 'docs/product/actors.md';

export const parseRegister = (lines) => {
  const rows = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('|')) return;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells[0] === 'Id' || /^:?-+:?$/.test(cells[0])) return;
    rows.push({ line: i + 1, cells, id: cells[0], status: cells[4] });
  });
  return rows;
};

export const NEXT_ID = /^Next id: ((REQ-[A-Z]{2,4}|WORK|PRIN)-(\d+))\s*$/;
export const nextIdOf = (lines) =>
  lines
    .slice(0, 10)
    .find((l) => l.startsWith('Next id:'))
    ?.match(NEXT_ID);
