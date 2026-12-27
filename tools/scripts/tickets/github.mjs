// The tickets in the private project repository, read and written through `gh api`, for the ticket
// jobs (similar.mjs, review-due.mjs, security-fields.mjs, full-register.mjs) and the security alert list
// (vulnerability-alerts.mjs). The project repository's workflows run the
// ticket jobs with its built-in token in GH_TOKEN; the alert list runs only on a developer's machine,
// where `gh` uses their own sign-in. CI in this
// public repository never runs them against the project repository: the tests put a fake `gh` first on
// PATH.
//
// Ticket text is untrusted input. It reaches `gh` only as a JSON body on stdin, never in an argument
// that a shell reads, and anything quoted from it in a comment goes through quote().
import { execFileSync } from 'node:child_process';

export const DEFAULT_REPO = 'He-Is-Real/project';

/** A failed read, write or argument: the job stops and fails, rather than reporting nothing to do. */
export class JobError extends Error {}

const gh = (args, input) => {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256e6,
    });
  } catch (error) {
    const why = (error.stderr || error.message || '').trim();
    throw new JobError(`gh ${args.slice(0, 4).join(' ')} failed: ${why}`);
  }
};

/**
 * A client for one repository. With dryRun, every write is printed with `log` and not sent; reads
 * still go to GitHub, so a dry run shows what a real run would do.
 */
export function github(repo, { dryRun = false, log = console.log } = {}) {
  const read = (path) => JSON.parse(gh(['api', `repos/${repo}/${path}`]));
  const readAll = (path) =>
    JSON.parse(
      gh(['api', '--paginate', '--slurp', `repos/${repo}/${path}`]),
    ).flat();
  const write = (method, path, body, what) => {
    if (dryRun) {
      log(`dry run: would ${what}`);
      return undefined;
    }
    const out = gh(
      ['api', '--method', method, `repos/${repo}/${path}`, '--input', '-'],
      JSON.stringify(body),
    );
    return out.trim() ? JSON.parse(out) : undefined;
  };
  return {
    repo,
    dryRun,
    /** Every ticket, open and closed; pull requests left out. `query` adds filters, as `&labels=x`. */
    tickets: (query = '') =>
      readAll(`issues?state=all&per_page=100${query}`).filter(
        (i) => !i.pull_request,
      ),
    /** The open alerts of one kind: `dependabot` or `code-scanning`. */
    openAlerts: (kind) => readAll(`${kind}/alerts?state=open&per_page=100`),
    ticket: (n) => read(`issues/${n}`),
    comments: (n) => readAll(`issues/${n}/comments?per_page=100`),
    /**
     * When a ticket's text was last written. Only GraphQL has it: the ticket's `updated_at` also
     * moves with every comment and label.
     */
    bodyWrittenAt: (n) => {
      const [owner, name] = repo.split('/');
      const answer = gh([
        'api',
        'graphql',
        '-f',
        `query=query($owner: String!, $name: String!, $number: Int!) {
          repository(owner: $owner, name: $name) {
            issue(number: $number) { createdAt lastEditedAt }
          }
        }`,
        '-f',
        `owner=${owner}`,
        '-f',
        `name=${name}`,
        '-F',
        `number=${n}`,
      ]);
      const { createdAt, lastEditedAt } =
        JSON.parse(answer).data.repository.issue;
      return lastEditedAt ?? createdAt;
    },
    comment: (n, body) =>
      write('POST', `issues/${n}/comments`, { body }, `comment on #${n}`),
    editComment: (id, body, n) =>
      write(
        'PATCH',
        `issues/comments/${id}`,
        { body },
        `edit its comment on #${n}`,
      ),
    open: ({ title, body, labels }) =>
      write(
        'POST',
        'issues',
        { title, body, labels },
        `open a ticket "${title}"`,
      ),
    /** Writes a ticket's title, text and state; only for a ticket whose whole text a job writes. */
    rewrite: (n, { title, body }) =>
      write(
        'PATCH',
        `issues/${n}`,
        { title, body, state: 'open' },
        `rewrite #${n}`,
      ),
    reopen: (n) =>
      write('PATCH', `issues/${n}`, { state: 'open' }, `reopen #${n}`),
    labels: () => readAll('labels?per_page=100').map((l) => l.name),
    createLabel: ({ name, color, description }) =>
      write(
        'POST',
        'labels',
        { name, color, description },
        `create the label "${name}"`,
      ),
    label: (n, name) =>
      write(
        'POST',
        `issues/${n}/labels`,
        { labels: [name] },
        `add the label "${name}" to #${n}`,
      ),
  };
}

/** Text quoted in a comment, as inline code: GitHub renders no mention, link or image inside it. */
export const quote = (text) =>
  `\`${String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/`/g, "'")}\``;

/** Creates the label when the repository has none by that name. */
export function ensureLabel(client, label) {
  if (!client.labels().includes(label.name)) client.createLabel(label);
}

/** The id hidden in a comment the jobs write, so a later run finds it again. */
export const marker = (kind, id) =>
  `<!-- ticket-jobs:${kind}${id ? ` ${id}` : ''} -->`;
export const findMarked = (comments, kind, id) =>
  comments.find((c) => c.body?.includes(marker(kind, id)));

/**
 * The full risk register (full-register.mjs), found by the marker its text starts with or by its title.
 * It repeats other tickets' words, so the duplicate finder leaves it out.
 */
export const FULL_REGISTER = {
  kind: 'full-register',
  title: "Full risk register (generated, don't edit)",
};
export const isFullRegister = (ticket) =>
  ticket.title === FULL_REGISTER.title ||
  Boolean(ticket.body?.startsWith(marker(FULL_REGISTER.kind)));

/** Runs a job's main(); a failed read or write prints why and exits 1. */
export async function runJob(name, main) {
  try {
    await main();
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    process.exit(1);
  }
}

/** --repo, --dry-run, --today, --root, --issue and --alerts-repo from argv; the rest stays in `words`. */
export function parseArgs(argv) {
  const opts = { repo: DEFAULT_REPO, dryRun: false, words: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (
      ['--repo', '--today', '--root', '--issue', '--alerts-repo'].includes(a)
    ) {
      if (argv[i + 1] === undefined) throw new JobError(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else opts.words.push(a);
  }
  return opts;
}
