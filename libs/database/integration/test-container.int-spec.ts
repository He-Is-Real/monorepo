import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  pinnedSurrealImage,
  removeTestContainer,
} from './support/global-setup';

// The integration and scale tests' own containers leave nothing on the machine.
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();

it('removing a test’s container removes its unnamed volumes and keeps a named one', () => {
  const name = `test-container-${randomBytes(6).toString('hex')}`;
  const volumes = () => docker('volume', 'ls', '-q').split('\n');
  let unnamed: string[] = [];
  docker('volume', 'create', name);
  try {
    docker(
      'create',
      '--name',
      name,
      '--volume',
      `${name}:/kept`,
      pinnedSurrealImage(),
    );
    const mounted = docker(
      'inspect',
      name,
      '--format',
      '{{range .Mounts}}{{println .Name}}{{end}}',
    ).split('\n');
    unnamed = mounted.filter((v) => v !== name);
    expect(unnamed, 'the image’s own volumes').not.toEqual([]);
    expect(volumes()).toEqual(expect.arrayContaining(mounted));
    removeTestContainer(name);
    const left = volumes();
    expect(unnamed.filter((v) => left.includes(v))).toEqual([]);
    expect(left).toContain(name);
  } finally {
    docker('rm', '--force', '--volumes', name);
    docker('volume', 'rm', '--force', name, ...unnamed);
  }
});
