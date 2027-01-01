import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { RefusedError } from '../app/config';

/** A file every checkout of this repository has, and nothing else does. */
const OURS = 'apps/dev-seed/src/private/folder.ts';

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
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, OURS)))
      throw new RefusedError(
        '--dir is inside this repository, which is public: keep the private files outside it',
      );
    if (at === dirname(at)) return folder;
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
