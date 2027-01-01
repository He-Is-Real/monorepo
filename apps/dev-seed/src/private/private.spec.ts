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
import { privateFolder } from './folder';
import { uploadPrivateFiles } from './upload';

describe('the commands for the private files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dev-seed-private-'));
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  describe('upload-private', () => {
    const upload = async (files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files))
        writeFileSync(join(dir, name), text);
      const stored: Record<string, string> = {};
      const printed = vi.spyOn(console, 'log').mockReturnValue();
      const bucket = {
        name: 'a-bucket',
        file: (name: string) => ({
          save: async (text: string) => void (stored[name] = text),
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
  });

  describe('--dir', () => {
    it('is a folder outside this repository', () => {
      expect(privateFolder(['--dir', dir])).toContain('dev-seed-private-');
    });

    it('is refused inside this repository, through a link or in another checkout too', () => {
      const link = join(dir, 'link');
      symlinkSync(__dirname, link);
      const checkout = join(dir, 'checkout');
      mkdirSync(join(checkout, 'apps/dev-seed/src/private'), {
        recursive: true,
      });
      writeFileSync(join(checkout, 'apps/dev-seed/src/private/folder.ts'), '');
      for (const inside of [__dirname, link, checkout, join(checkout, 'apps')])
        expect(() => privateFolder(['--dir', inside]), inside).toThrow(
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
