// A pull request's description as the checks read it: line endings made plain, HTML comments and fenced
// code blocks removed (a template's prompts and examples never count), each line trimmed. Shared by
// pr-ticket-line.mjs, pr-bugs-line.mjs and pr-risk-line.mjs.
import { readFileSync } from 'node:fs';

// GitHub allows no person a name with brackets, so nobody can pose as one of these.
export const UPDATE_BOTS = ['renovate[bot]', 'dependabot[bot]'];

const descriptionLines = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/^ *```[\s\S]*?(^ *```|(?![\s\S]))/gm, '')
    .split('\n')
    .map((line) => line.trim());

/** The description CI pipes in on standard input. */
export const readDescription = () => descriptionLines(readFileSync(0, 'utf8'));
