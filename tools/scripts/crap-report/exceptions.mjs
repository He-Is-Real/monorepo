// The exceptions file (see ../crap-report.mjs, "Ceilings"): its entries type-checked, then each
// applied to the one function it names.
import { positional } from './functions.mjs';

export const THRESHOLD = 30;
export const EXCEPTIONS = 'tools/crap-exceptions.json';

/** Text from the exceptions file on one line, so it cannot break a list or table. */
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();

/**
 * The exceptions file's text → { entries, problems }. Every field is type-checked, and nothing in
 * the file can stop the report. An entry needs a file and a function; one with no reason, or a
 * ceiling that is not a number above the threshold, raises nothing. A missing or malformed date
 * is a problem only.
 */
export function readExceptions(text, threshold = THRESHOLD) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    return {
      entries: [],
      problems: [`it is not valid JSON (${oneLine(error.message)})`],
    };
  }
  if (!Array.isArray(list)) {
    return { entries: [], problems: ['it must be a JSON array of entries'] };
  }
  const entries = [];
  const problems = [];
  list.forEach((entry, i) => {
    const at = `entry ${i + 1}`;
    if (
      typeof entry?.file !== 'string' ||
      typeof entry?.function !== 'string'
    ) {
      problems.push(`${at} needs a "file" and a "function", as text`);
      return;
    }
    const what = `${at} (\`${oneLine(entry.file)}\` ${oneLine(entry.function)})`;
    const bad = [];
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      bad.push('has no reason');
    }
    if (
      typeof entry.ceiling !== 'number' ||
      !Number.isFinite(entry.ceiling) ||
      entry.ceiling <= threshold
    ) {
      bad.push(`needs a "ceiling", a number above ${threshold}`);
    }
    if (bad.length > 0) {
      problems.push(`${what} ${bad.join(' and ')}, so it raises nothing`);
      return;
    }
    if (
      typeof entry.date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)
    ) {
      problems.push(`${what} needs a "date" as YYYY-MM-DD`);
    }
    entries.push({
      file: entry.file,
      function: entry.function,
      ceiling: entry.ceiling,
      reason: oneLine(entry.reason),
      what,
    });
  });
  return { entries, problems };
}

/**
 * Scored rows and exception entries → { ceilings: row → { ceiling, reason }, lower, problems }.
 * An entry applies to the one function with its file and name; when it names none, more than
 * one, or an unnamed function by position, or another entry names the same function, it applies
 * nothing and is a problem. `lower`
 * lists the entries whose ceiling is above the score rounded up ({ row, ceiling, to }): a
 * ceiling only goes down.
 */
export function applyExceptions(rows, entries, threshold = THRESHOLD) {
  const ceilings = new Map();
  const lower = [];
  const problems = [];
  const id = (file, name) => `${file}\0${name}`;
  const rowsBy = Map.groupBy(rows, (r) => id(r.file, r.name));
  for (const [key, group] of Map.groupBy(entries, (e) =>
    id(e.file, e.function),
  )) {
    const found = rowsBy.get(key) ?? [];
    const e = group[0];
    if (positional(e.function)) {
      for (const each of group) {
        problems.push(
          `${each.what}: names an unnamed function by its position, so it applies nothing; give this function a name, or put the ceiling on a named function`,
        );
      }
    } else if (group.length > 1) {
      problems.push(
        `${e.what}: ${group.length} entries for the same function, so none applies; keep one`,
      );
    } else if (found.length === 0) {
      problems.push(
        `${e.what}: no such function any more; remove this exception`,
      );
    } else if (found.length > 1) {
      problems.push(
        `${e.what}: ${found.length} functions have this name, so it applies to none; rename one`,
      );
    } else if (found[0].crap <= threshold) {
      problems.push(
        `${e.what}: scores ${found[0].crap}, ${threshold} or under; remove this exception`,
      );
    } else {
      const r = found[0];
      ceilings.set(r, { ceiling: e.ceiling, reason: e.reason });
      if (Math.ceil(r.crap) < e.ceiling) {
        lower.push({ row: r, ceiling: e.ceiling, to: Math.ceil(r.crap) });
      }
    }
  }
  return { ceilings, lower, problems };
}
