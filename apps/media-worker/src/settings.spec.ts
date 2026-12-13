import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workerSettings } from './settings';

/**
 * The worker's settings as tools/scripts/media-worker.sh sets them, checked before it signs in:
 * one that is missing or wrong stops the start-up with the setting's name (never its value).
 * Real files: the work folder, and the site's default background from assets/.
 */
describe('the media worker’s settings', () => {
  const background = join(
    __dirname,
    '..',
    'assets',
    'default-audio-background.jpg',
  );
  let dir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'worker-settings-'));
    env = {
      GCP_PROJECT: 'heisreal-dev',
      MEDIA_WORKER_ACCOUNT: 'media-worker@heisreal-dev.iam.gserviceaccount.com',
      RESULT_WRITER_URL: 'https://workflow-abc123-nw.a.run.app/v1/',
      BUNNY_STREAM_LIBRARY_ID: '424242',
      BUNNY_STREAM_READONLY_KEY_SECRET: 'bunny-stream-readonly-key',
      MEDIA_WORKER_WORK_DIR: dir,
      MEDIA_WORKER_DEFAULT_PICTURE: background,
      APP_PORT: '7341',
      APP_API_TOKEN: 'a'.repeat(32),
    };
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('reads the settings media-worker.sh passes', () => {
    const settings = workerSettings(env);
    expect(settings).toEqual({
      project: 'heisreal-dev',
      account: 'media-worker@heisreal-dev.iam.gserviceaccount.com',
      writerUrl: new URL('https://workflow-abc123-nw.a.run.app/v1/'),
      library: '424242',
      keySecret: 'bunny-stream-readonly-key',
      workDir: dir,
      defaultPicture: background,
      port: 7341,
      appApiToken: 'a'.repeat(32),
      recogniser: null,
    });
    // The writer's origin is the ID tokens' audience.
    expect(settings.writerUrl.origin).toBe(
      'https://workflow-abc123-nw.a.run.app',
    );
  });

  it.each([
    ['GCP_PROJECT', undefined],
    ['GCP_PROJECT', 'heisreal dev'],
    ['MEDIA_WORKER_ACCOUNT', ''],
    ['BUNNY_STREAM_LIBRARY_ID', 'library'],
    ['BUNNY_STREAM_LIBRARY_ID', '1234567890123'],
    ['BUNNY_STREAM_READONLY_KEY_SECRET', 'projects/p/secrets/key'],
    ['APP_PORT', '7'],
    ['APP_PORT', '734100'],
    ['APP_API_TOKEN', 'short'],
    ['APP_API_TOKEN', `${'a'.repeat(32)}!`],
  ])('refuses %s set to %j, naming it', (name, value) => {
    env[name] = value;
    expect(() => workerSettings(env)).toThrow(
      `${name} is missing or malformed`,
    );
  });

  it.each([['false'], ['']])(
    'leaves transcription off with TRANSCRIBE_ENABLED set to %j, as when unset (REQ-TRN-018)',
    (value) => {
      env['TRANSCRIBE_ENABLED'] = value;
      expect(workerSettings(env).recogniser).toBeNull();
    },
  );

  it.each([['yes'], ['1'], ['TRUE']])(
    'refuses TRANSCRIBE_ENABLED set to %j: a typo never turns transcription on (REQ-TRN-018)',
    (value) => {
      env['TRANSCRIBE_ENABLED'] = value;
      expect(() => workerSettings(env)).toThrow(
        'TRANSCRIBE_ENABLED must be true or false',
      );
    },
  );

  it.each([[undefined], ['latest'], ['ghcr.io/he-is-real/media-recogniser']])(
    'refuses to start with transcription on and RECOGNISER_IMAGE %j, so no transcribe job is taken only to fail (REQ-TRN-018)',
    (image) => {
      env['TRANSCRIBE_ENABLED'] = 'true';
      env['RECOGNISER_IMAGE'] = image;
      expect(() => workerSettings(env)).toThrow(
        'TRANSCRIBE_ENABLED is true, but RECOGNISER_IMAGE (the speech recogniser) is missing or malformed',
      );
    },
  );

  it.each([
    ['ghcr.io/he-is-real/media-recogniser:dev'],
    [`ghcr.io/he-is-real/media-recogniser@sha256:${'a'.repeat(64)}`],
    ['localhost/media-recogniser:test'],
  ])(
    'turns transcription on with the recogniser image %s (REQ-TRN-018)',
    (image) => {
      env['TRANSCRIBE_ENABLED'] = 'true';
      env['RECOGNISER_IMAGE'] = image;
      expect(workerSettings(env).recogniser).toEqual({ image });
    },
  );

  it('turns transcription on with recognise.py inside the worker image (REQ-TRN-018, REQ-TRN-019)', async () => {
    const script = join(dir, 'recognise.py');
    await writeFile(script, '');
    env['TRANSCRIBE_ENABLED'] = 'true';
    env['RECOGNISER_SCRIPT'] = script;
    expect(workerSettings(env).recogniser).toEqual({ script });
  });

  it.each([
    ['a relative path', () => 'recognise.py'],
    ['a file that isn’t there', () => join(dir, 'gone.py')],
  ])(
    'refuses a recogniser script that is %s, so no transcribe job is taken only to fail (REQ-TRN-018)',
    (_, script) => {
      env['TRANSCRIBE_ENABLED'] = 'true';
      env['RECOGNISER_SCRIPT'] = script();
      expect(() => workerSettings(env)).toThrow(
        'RECOGNISER_SCRIPT (the speech recogniser) is not an existing absolute path',
      );
    },
  );

  it('refuses both recognisers at once: which one runs is never a guess', async () => {
    const script = join(dir, 'recognise.py');
    await writeFile(script, '');
    env['TRANSCRIBE_ENABLED'] = 'true';
    env['RECOGNISER_SCRIPT'] = script;
    env['RECOGNISER_IMAGE'] = 'ghcr.io/he-is-real/media-recogniser:dev';
    expect(() => workerSettings(env)).toThrow('name one recogniser');
  });

  it('refuses a result writer that isn’t https: the worker’s ID tokens would go in the clear', () => {
    env['RESULT_WRITER_URL'] = 'http://workflow-abc123-nw.a.run.app';
    expect(() => workerSettings(env)).toThrow(
      'RESULT_WRITER_URL must be https',
    );
    env['RESULT_WRITER_URL'] = 'workflow';
    expect(() => workerSettings(env)).toThrow();
  });

  it.each([
    ['a relative path', () => 'work'],
    ['a folder that isn’t there', () => join(dir, 'gone')],
  ])('refuses a work folder that is %s', (_, path) => {
    env['MEDIA_WORKER_WORK_DIR'] = path();
    expect(() => workerSettings(env)).toThrow(
      'MEDIA_WORKER_WORK_DIR must be an existing absolute path',
    );
  });

  it.each([
    ['a relative path', async () => 'assets/default-audio-background.jpg'],
    ['a file that isn’t there', async () => join(dir, 'gone.jpg')],
    [
      'a file that isn’t a JPEG',
      async () => {
        const file = join(dir, 'picture.jpg');
        await writeFile(file, 'RIFF\0\0\0\0WEBPVP8 ');
        return file;
      },
    ],
  ])('refuses a default background that is %s', async (_, path) => {
    env['MEDIA_WORKER_DEFAULT_PICTURE'] = await path();
    expect(() => workerSettings(env)).toThrow(
      'MEDIA_WORKER_DEFAULT_PICTURE must be an existing absolute path to a JPEG',
    );
  });
});
