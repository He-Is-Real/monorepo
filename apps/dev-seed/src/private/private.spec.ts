import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bucket } from '@google-cloud/storage';
import { NONSENSE_WORDS, nonsenseFiles } from '../../testing/nonsense';
import { RefusedError } from '../app/config';
import { privateFile, privateFolder } from './folder';
import { uploadPrivateFiles } from './upload';

describe('the commands for the private files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dev-seed-private-'));
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  describe('upload-private', () => {
    const upload = async (files: Record<string, string>, failure?: Error) => {
      for (const [name, text] of Object.entries(files))
        writeFileSync(join(dir, name), text);
      const stored: Record<string, string> = {};
      const printed = vi.spyOn(console, 'log').mockReturnValue();
      const bucket = {
        name: 'a-bucket',
        file: (name: string) => ({
          save: async (text: string) => {
            if (failure) throw failure;
            stored[name] = text;
          },
        }),
      } as unknown as Bucket;
      const error = await uploadPrivateFiles(dir, bucket).then(
        () => undefined,
        (err: Error) => err,
      );
      const lines = printed.mock.calls.flat().join('\n');
      printed.mockRestore();
      expect(`${lines} ${error?.message}`).not.toMatch(NONSENSE_WORDS);
      return { stored, lines, error };
    };

    it('puts the two files in the bucket as they are, and no other file of the folder', async () => {
      const { stored, lines, error } = await upload({
        ...nonsenseFiles(),
        'story-sources.json': '{}',
      });
      expect(error).toBeUndefined();
      expect(stored).toEqual(nonsenseFiles());
      expect(lines).toContain('gs://a-bucket/test-stories.json');
      expect(lines).toContain('gs://a-bucket/ai-config.json');
    });

    it('uploads neither when one is missing or has a problem', async () => {
      const files = nonsenseFiles();
      const without = await upload({
        'test-stories.json': files['test-stories.json'],
      });
      expect(without.error).toBeInstanceOf(RefusedError);
      expect(without.error?.message).toContain('ai-config.json');
      expect(without.stored).toEqual({});
      const wrong = await upload({ ...files, 'ai-config.json': '{"quux": 1}' });
      expect(wrong.error).toBeInstanceOf(RefusedError);
      expect(wrong.stored).toEqual({});
    });

    it('says which file could not be written and the error’s code, never the error’s own words', async () => {
      const failing = async (code: unknown) =>
        (
          await upload(
            nonsenseFiles(),
            Object.assign(new Error('Quux plover'), { code }),
          )
        ).error?.message;
      expect(await failing(403)).toBe(
        "couldn't write gs://a-bucket/test-stories.json (403)",
      );
      expect(await failing('Quux plover')).toContain('(no error code)');
    });
  });

  describe('--dir', () => {
    it('is a folder outside this repository', () => {
      expect(privateFolder(['--dir', dir])).toContain('dev-seed-private-');
    });

    it('is refused inside this repository, through a link or in another checkout too', () => {
      const link = join(dir, 'link');
      symlinkSync(__dirname, link);
      for (const inside of [__dirname, link])
        expect(() => privateFolder(['--dir', inside]), inside).toThrow(
          /inside this repository/,
        );
    });

    /** An empty Git repository with this remote, and a folder inside it: no branch's files help. */
    const checkout = (name: string, remote: string) => {
      const folder = join(dir, name, 'notes');
      mkdirSync(folder, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', join(dir, name), ...args]);
      git('init', '--quiet');
      git('remote', 'add', 'origin', remote);
      return folder;
    };

    it('is refused in any checkout of this repository, whatever its branch holds, and not in another', () => {
      for (const [i, remote] of [
        'https://github.com/He-Is-Real/monorepo.git',
        'https://github.com/he-is-real/monorepo',
        'git@github.com:He-Is-Real/monorepo.git',
        'https://github.com/someone/monorepo.git',
        '/home/someone/monorepo',
      ].entries())
        expect(
          () => privateFolder(['--dir', checkout(`ours-${i}`, remote)]),
          remote,
        ).toThrow(/inside this repository/);
      const other = checkout(
        'other',
        'https://github.com/He-Is-Real/project.git',
      );
      expect(privateFolder(['--dir', other])).toContain('other');
    });

    it('may not hold a link that leads a file into this repository, or nowhere', () => {
      const ours = checkout('ours', 'https://github.com/He-Is-Real/monorepo');
      expect(privateFile(dir, 'ai-config.json')).toBe(
        join(dir, 'ai-config.json'),
      );
      symlinkSync(join(ours, 'ai-config.json'), join(dir, 'ai-config.json'));
      expect(() => privateFile(dir, 'ai-config.json')).toThrow(
        /link to nothing/,
      );
      writeFileSync(join(ours, 'ai-config.json'), '{}');
      expect(() => privateFile(dir, 'ai-config.json')).toThrow(
        /inside this repository/,
      );
    });

    it('is refused when it is missing or not a folder', () => {
      writeFileSync(join(dir, 'file'), '');
      for (const args of [
        [],
        ['--dir', join(dir, 'nothing')],
        ['--dir', join(dir, 'file')],
      ])
        expect(() => privateFolder(args)).toThrow(RefusedError);
    });
  });
});
