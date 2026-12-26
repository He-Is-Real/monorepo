// A pull request's description as the checks read it: line endings made plain, HTML comments and fenced
// code blocks removed (a template's prompts and examples never count), each line trimmed. Shared by
// pr-ticket-line.mjs, pr-bugs-line.mjs and pr-risk-line.mjs.
import { readFileSync } from 'node:fs';

// GitHub allows no person a name with brackets, so nobody can pose as one of these.
export const UPDATE_BOTS = ['renovate[bot]', 'dependabot[bot]'];

export const descriptionLines = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/^ *(```|~~~)[\s\S]*?(^ *\1|(?![\s\S]))/gm, '')
    .split('\n')
    .map((line) => line.trim());

/** The description CI pipes in on standard input, exactly as written. */
export const readRawDescription = () => readFileSync(0, 'utf8');

/** The same, as lines the checks may count. */
export const readDescription = () => descriptionLines(readRawDescription());
