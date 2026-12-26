// Builds and edits a risk register's one table (docs/risks/register.md) for the scripts' tests.
import assert from 'node:assert/strict';
import { COLUMNS } from '../docs-check/risks.mjs';

const line = (cells) => `| ${cells.join(' | ')} |`;

/** One risk's row; `fields` is a list of [column, value], and a column left out is an empty cell. */
export const row = (id, title, fields) => {
  const values = new Map(fields);
  for (const name of values.keys()) assert.ok(COLUMNS.includes(name), name);
  return line([
    `<a id="${id.toLowerCase()}"></a>${id}`,
    title,
    ...COLUMNS.slice(2).map((name) => values.get(name) ?? ''),
  ]);
};

/** The table, with these rows in this order. */
export const table = (...rows) =>
  [line(COLUMNS), line(COLUMNS.map(() => '---')), ...rows, ''].join('\n');

/** The whole file: its Next id line, whose "last added" names the row with the id just below, and the table. */
export const registerText = (next, ...rows) => {
  const last = `RISK-${String(Number(next.slice(-3)) - 1).padStart(3, '0')}`;
  const title =
    rows.find((r) => r.includes(`</a>${last} |`))?.split(' | ')[1] ??
    'A deleted risk';
  return [
    '# Risk register',
    '',
    `Next id: ${next} (last added: ${last} ${title})`,
    '',
    '## Risks',
    '',
    table(...rows),
  ].join('\n');
};

/** `text` with the first risk's cell in `column` changed from `from` to `to`. */
export const setCell = (text, column, from, to) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith('| <a id='));
  const cells = lines[at].slice(2, -2).split(' | ');
  const k = COLUMNS.indexOf(column);
  assert.equal(cells[k], from, column);
  cells[k] = to;
  lines[at] = line(cells);
  return lines.join('\n');
};
