import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { RefusedError } from '../app/config';

/**
 * This repository's name at the end of a line of `git remote -v`, whoever owns the copy: a fork or a
 * clone of a local folder counts too. The remotes are the same on every branch, however old.
 */
const OURS = /[/:]monorepo(\.git)?\/?\s+\((fetch|push)\)/im;

/**
 * The folder named by `--dir`, which holds the private files. Refuses one inside any checkout of this
 * public repository, a link to one included, so the files can't be committed here.
 */
export function privateFolder(args = process.argv.slice(2)): string {
  const { values } = parseArgs({ args, options: { dir: { type: 'string' } } });
  if (!values.dir) throw new RefusedError('--dir <folder> is required');
  if (!existsSync(values.dir) || !statSync(values.dir).isDirectory())
    throw new RefusedError('--dir is not a folder');
  const folder = realpathSync(values.dir);
  refuseOurs(folder, '--dir');
  return folder;
}

/**
 * The real path of a private file in that folder, whether or not it is there yet. Refuses a link into
 * this repository, or to nothing.
 */
export function privateFile(folder: string, name: string): string {
  const path = join(folder, name);
  if (!lstatSync(path, { throwIfNoEntry: false })) return path;
  if (!existsSync(path))
    throw new RefusedError(`${name} in --dir is a link to nothing`);
  const real = realpathSync(path);
  refuseOurs(dirname(real), `${name} in --dir`);
  return real;
}

function refuseOurs(folder: string, what: string): void {
  if (OURS.test(remotes(folder)))
    throw new RefusedError(
      `${what} is inside this repository, which is public: keep the private files outside it`,
    );
}

/** The remotes of the Git repository the folder is in; none outside one. Refuses when git can't say. */
function remotes(folder: string): string {
  // A Git hook sets GIT_DIR and others, which would name another repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );
  try {
    return execFileSync('git', ['-C', folder, 'remote', '-v'], {
      encoding: 'utf8',
      env: { ...env, LC_ALL: 'C', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' },
      stdio: 'pipe',
    });
  } catch (err) {
    const { stderr } = err as { stderr?: string };
    if (stderr?.includes('not a git repository (or any')) return '';
    throw new RefusedError("git couldn't say which repository --dir is in");
  }
}

/** Runs a command: exit 2 when it refused, 1 when it failed. Its errors never quote the files. */
export function runPrivateCommand(
  name: string,
  command: () => Promise<void>,
): void {
  Promise.resolve()
    .then(command)
    .then(
      () => process.exit(0),
      (err: unknown) => {
        console.error(`${name} failed: ${(err as Error).message}`);
        process.exit(err instanceof RefusedError ? 2 : 1);
      },
    );
}
