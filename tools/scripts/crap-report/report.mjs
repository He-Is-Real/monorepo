// The report's output (see ../crap-report.mjs): the GitHub warning annotations for the job log and
// the markdown summary.
import { EXCEPTIONS, THRESHOLD } from './exceptions.mjs';

const pct = (n) => `${Math.round(n * 100)}%`;
const cell = (text) => String(text).replace(/\s+/g, ' ').replaceAll('|', '\\|');

/** The most a row may score without a warning: its own ceiling, else the threshold. */
const limit = (r, threshold) => r.exception?.ceiling ?? threshold;
const warned = (r, threshold) => r.crap > limit(r, threshold);
const overWhat = (r, threshold) =>
  r.exception ? `its ceiling of ${r.exception.ceiling}` : threshold;

const escapeData = (s) =>
  s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (s) =>
  escapeData(s).replaceAll(':', '%3A').replaceAll(',', '%2C');

/** GitHub warning annotations for the changed rows over their ceiling (or the threshold). */
export function annotations(changed, threshold = THRESHOLD) {
  return changed
    .filter((r) => warned(r, threshold))
    .map((r) => {
      const ceiling = r.exception
        ? `, over its ceiling of ${r.exception.ceiling}`
        : '';
      const message = `${r.name}: complexity ${r.complexity}, coverage ${pct(r.coverage)}${ceiling}. Split it, test it at the right level, or raise its ceiling with a reason`;
      return `::warning file=${escapeProperty(r.file)},line=${r.line},title=${escapeProperty(`CRAP ${r.crap}`)}::${escapeData(message)}`;
    });
}

/** GitHub warning annotations at each function whose ceiling should come down. */
export function lowerAnnotations(lower) {
  return lower.map(({ row: r, ceiling, to }) => {
    const message = `${r.name} scores ${r.crap}, under its ceiling of ${ceiling}. Lower the ceiling to ${to} in ${EXCEPTIONS}`;
    return `::warning file=${escapeProperty(r.file)},line=${r.line},title=${escapeProperty(`CRAP ceiling ${ceiling}`)}::${escapeData(message)}`;
  });
}

/**
 * The report's lines for the job log: the escaped annotations only. The summary is never echoed
 * there, since its names and reasons would be read as workflow commands.
 */
export function logLines({ changed = [], lower = [] }) {
  return [...annotations(changed), ...lowerAnnotations(lower)];
}

const row = (r) =>
  `| ${r.crap} | ${r.complexity} | ${pct(r.coverage)} | ${cell(r.name)} | \`${r.file}:${r.line}\` |`;
const note = (r, threshold) => {
  const over = warned(r, threshold) ? `**over ${overWhat(r, threshold)}**` : '';
  if (!r.exception) return over;
  const ceiling = `ceiling ${r.exception.ceiling}: ${cell(r.exception.reason)}`;
  return over ? `${over}; ${ceiling}` : ceiling;
};
const warning = (count, threshold) =>
  `**⚠️ ${count} over ${threshold} (or over their own ceiling).** For each: split it, test it at the right level, or raise its ceiling with a reason in \`${EXCEPTIONS}\`.`;

/**
 * rows: the scored rows, with `exception` ({ ceiling, reason }) where one applies; changed (pull
 * requests only): rows the branch touches, with `base`; lower and problems: from the exceptions
 * file (applyExceptions), ceilings to lower first.
 */
export function markdown({
  rows,
  runs,
  changed,
  problems = [],
  lower = [],
  threshold = THRESHOLD,
  top = 20,
}) {
  const over = (n) => rows.filter((r) => r.crap > n).length;
  const failed = runs.filter((r) => !r.passed);
  const lines = [
    '## CRAP report (services and worker bash scripts)',
    '',
    'CRAP = complexity² × (1 − coverage)³ + complexity, per function; coverage from the unit and',
    "integration tests, and for bash from bash's own trace of the tests that run the scripts. A",
    `score over ${threshold}, or over the function's own ceiling in`,
    `\`${EXCEPTIONS}\`, is a warning, never a failure. Full list in the \`crap-report\` artifact.`,
    '',
  ];
  if (lower.length > 0) {
    lines.push(
      '### Ceilings to lower',
      '',
      `A ceiling only goes down: set each to the function's score rounded up in \`${EXCEPTIONS}\`.`,
      '',
      ...lower.map(
        ({ row: r, ceiling, to }) =>
          `- ⚠️ ${cell(r.name)} (\`${r.file}:${r.line}\`) scores ${r.crap}, under its ceiling of ${ceiling}: lower the ceiling to ${to}.`,
      ),
      '',
    );
  }
  if (problems.length > 0) {
    lines.push(
      `### Problems in \`${EXCEPTIONS}\``,
      '',
      ...problems.map((p) => `- ⚠️ ${p}`),
      '',
    );
  }
  if (changed) {
    lines.push('### Functions this pull request adds or changes', '');
    if (changed.length === 0) {
      lines.push(
        'None: the pull request adds or changes no function in scope.',
        '',
      );
    } else {
      const count = changed.filter((r) => warned(r, threshold)).length;
      lines.push(
        count === 0
          ? `None over ${threshold} or over its own ceiling.`
          : warning(count, threshold),
        '',
        'Worst first. "Complexity on base" is from the merge base: "new" when the function is not',
        'there, "?" when its name is not unique there or here.',
        '',
        '| CRAP | Complexity | Coverage | Function | File | Complexity on base | Note |',
        '| --: | --: | --: | --- | --- | --: | --- |',
        ...changed.map((r) => `${row(r)} ${r.base} | ${note(r, threshold)} |`),
        '',
      );
    }
    lines.push('### All services and bash scripts', '');
  }
  lines.push(
    `| Functions | CRAP over 30 | CRAP over 100 |`,
    `| --: | --: | --: |`,
    `| ${rows.length} | ${over(30)} | ${over(100)} |`,
    '',
  );
  if (failed.length > 0) {
    lines.push(
      `**${failed.length} of ${runs.length} test runs failed**, so their coverage may be missing: ${failed.map((r) => `\`${r.config}\``).join(', ')}.`,
      '',
    );
  }
  const flagged = rows.filter((r) => warned(r, threshold));
  if (flagged.length === 0) {
    lines.push(`None over ${threshold} or over its own ceiling.`, '');
  } else {
    lines.push(
      warning(flagged.length, threshold),
      '',
      '| CRAP | Complexity | Coverage | Function | File | Note |',
      '| --: | --: | --: | --- | --- | --- |',
      ...flagged.map((r) => `${row(r)} ${note(r, threshold)} |`),
      '',
    );
  }
  lines.push(
    `Worst ${Math.min(top, rows.length)}:`,
    '',
    '| CRAP | Complexity | Coverage | Function | File | Note |',
    '| --: | --: | --: | --- | --- | --- |',
    ...rows.slice(0, top).map((r) => `${row(r)} ${note(r, threshold)} |`),
    '',
  );
  return lines.join('\n');
}
