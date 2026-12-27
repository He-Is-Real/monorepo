import {
  isImageName,
  LocalParakeetRecogniser,
  ParakeetRecogniser,
  parseRecognition,
  readyRecogniser,
  RecogniserUnavailable,
  type RunResult,
  runCommand,
} from './parakeet';

/**
 * The worker's side of the Parakeet recogniser image (PTR1, TC9): how it starts the container,
 * what it believes of its answer, and when the recogniser itself, not the file, is at fault. The
 * image itself is tested on spoken words by recogniser/smoke-test.sh, in CI on both platforms.
 */
const IMAGE = 'ghcr.io/he-is-real/media-recogniser:dev';
const LINE = JSON.stringify({
  language: 'en',
  segments: [
    { start: 0.034, end: 0.574, text: 'Hello.' },
    { start: 1.042, end: 2.366, text: 'This is a test.' },
  ],
});

const fake = (result: RunResult) => {
  const calls: { command: string; args: readonly string[] }[] = [];
  const recogniser = new ParakeetRecogniser(IMAGE, async (command, args) => {
    calls.push({ command, args });
    return result;
  });
  return { calls, recogniser };
};

describe('the Parakeet recogniser', () => {
  it('runs the image as an ordinary user that can read the worker’s files, with no network, no container log of its output (the transcript), a read-only root and only the job’s folder, read-only, and reads its segments and language (REQ-TRN-010)', async () => {
    const { calls, recogniser } = fake({ code: 0, stdout: LINE });
    await expect(
      recogniser.recognise('/run/user/1000/work/transcribe-abc/sound.mp4'),
    ).resolves.toEqual({
      language: 'en',
      segments: [
        { start: 0.034, end: 0.574, text: 'Hello.' },
        { start: 1.042, end: 2.366, text: 'This is a test.' },
      ],
    });
    expect(calls).toHaveLength(1);
    const { command, args } = calls[0];
    expect(command).toBe('podman');
    expect(args).toEqual(
      expect.arrayContaining([
        'run',
        '--rm',
        '--log-driver=none',
        '--pull=never',
        '--network=none',
        '--read-only',
        '--cap-drop=all',
        '--security-opt=no-new-privileges',
        '--userns=keep-id:uid=65534,gid=65534',
        '/run/user/1000/work/transcribe-abc:/in:ro,Z',
      ]),
    );
    expect(args.slice(-2)).toEqual([IMAGE, '/in/sound.mp4']);
  });

  it('gives no language when the recogniser heard no words (REQ-TRN-002)', async () => {
    const { recogniser } = fake({
      code: 0,
      stdout: JSON.stringify({ language: null, segments: [] }),
    });
    await expect(recogniser.recognise('/w/j/sound.mp4')).resolves.toEqual({
      language: undefined,
      segments: [],
    });
  });

  it.each([
    [
      'Podman not installed',
      { code: null, stdout: '', startError: 'ENOENT' },
      'ENOENT',
    ],
    [
      'the image missing (Podman’s own failure)',
      { code: 125, stdout: '' },
      'podman_125',
    ],
    ['the command not runnable', { code: 126, stdout: '' }, 'podman_126'],
  ])(
    'tells %s apart from a failed recognition, so the job’s tries aren’t used up (REQ-TRN-018)',
    async (_, result, code) => {
      const { recogniser } = fake(result);
      const err = await recogniser.recognise('/w/j/sound.mp4').catch((e) => e);
      expect(err).toBeInstanceOf(RecogniserUnavailable);
      expect(err.code).toBe(code);
    },
  );

  it.each([
    ['it fails on the file', { code: 1, stdout: '' }],
    ['it times out', { code: null, stdout: '' }],
    ['its answer isn’t JSON', { code: 0, stdout: 'Hello' }],
  ])('throws a plain error when %s (REQ-TRN-010)', async (_, result) => {
    const { recogniser } = fake(result);
    const err = await recogniser.recognise('/w/j/sound.mp4').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RecogniserUnavailable);
  });

  it('is ready only when Podman can start the image as a job does (REQ-TRN-018)', async () => {
    const there = fake({ code: 0, stdout: '' });
    await expect(there.recogniser.ready()).resolves.toBe(true);
    await there.recogniser.recognise('/w/j/sound.mp4').catch(() => undefined);
    const [check, job] = there.calls.map(({ args }) => args);
    // Every flag of a job up to its time limit and folder, so what stops a job stops the start-up.
    const shared = job.slice(
      0,
      job.findIndex((a) => a.startsWith('--timeout=')),
    );
    expect(shared).toContain('--userns=keep-id:uid=65534,gid=65534');
    expect(check.slice(0, shared.length)).toEqual(shared);
    expect(check.slice(shared.length, -1)).toEqual([
      '--entrypoint=python',
      IMAGE,
      '-c',
    ]);
    // 125: the image is missing, or Podman refuses a flag. 1: it runs as another user.
    for (const code of [125, 1]) {
      await expect(fake({ code, stdout: '' }).recogniser.ready()).resolves.toBe(
        false,
      );
    }
  });

  it('refuses an image name that isn’t one', () => {
    expect(isImageName(IMAGE)).toBe(true);
    expect(isImageName('localhost/media-recogniser:test')).toBe(true);
    expect(isImageName('media-recogniser')).toBe(false);
    expect(isImageName('ghcr.io/x/y:dev --privileged')).toBe(false);
    expect(() => new ParakeetRecogniser('--privileged')).toThrow();
  });
});

describe('the recogniser inside the worker image', () => {
  const SCRIPT = '/opt/recogniser/recognise.py';
  const local = (result: RunResult) => {
    const calls: {
      command: string;
      args: readonly string[];
      env?: NodeJS.ProcessEnv;
    }[] = [];
    const recogniser = new LocalParakeetRecogniser(
      SCRIPT,
      async (command, args, limits) => {
        calls.push({ command, args, env: limits.env });
        return result;
      },
    );
    return { calls, recogniser };
  };

  it('runs recognise.py on the file with no network and none of the worker’s settings, tokens or credentials in its environment, and reads its answer (REQ-TRN-010)', async () => {
    const saved = { ...process.env };
    process.env['APP_API_TOKEN'] = 'secret-token';
    process.env['GOOGLE_APPLICATION_CREDENTIALS'] = '/run/identity/creds.json';
    process.env['TMPDIR'] = '/work';
    try {
      const { calls, recogniser } = local({ code: 0, stdout: LINE });
      await expect(
        recogniser.recognise('/work/transcribe-abc/sound.mp4'),
      ).resolves.toMatchObject({ language: 'en' });
      expect(calls[0].command).toBe('unshare');
      expect(calls[0].args).toEqual([
        '--user',
        '--net',
        '--',
        'python3',
        '-I',
        SCRIPT,
        '/work/transcribe-abc/sound.mp4',
      ]);
      const env = calls[0].env ?? {};
      expect(env['TMPDIR']).toBe('/work');
      expect(env['HF_HUB_OFFLINE']).toBe('1');
      expect(env['ORT_DISABLE_TELEMETRY']).toBe('1');
      expect(env).not.toHaveProperty('APP_API_TOKEN');
      expect(env).not.toHaveProperty('GOOGLE_APPLICATION_CREDENTIALS');
    } finally {
      process.env = saved;
    }
  });

  it('tells the recogniser missing apart from a failed recognition, so the job’s tries aren’t used up (REQ-TRN-018)', async () => {
    const missing = local({ code: null, stdout: '', startError: 'ENOENT' });
    const err = await missing.recogniser
      .recognise('/w/j/sound.mp4')
      .catch((e) => e);
    expect(err).toBeInstanceOf(RecogniserUnavailable);
    const failed = local({ code: 1, stdout: '' });
    const err2 = await failed.recogniser
      .recognise('/w/j/sound.mp4')
      .catch((e) => e);
    expect(err2).not.toBeInstanceOf(RecogniserUnavailable);
  });

  it('is ready only when it can run without network, Python imports the recogniser’s packages and the script is there (REQ-TRN-018)', async () => {
    const there = local({ code: 0, stdout: '' });
    await expect(there.recogniser.ready()).resolves.toBe(true);
    expect(there.calls[0].command).toBe('unshare');
    expect(there.calls[0].args.slice(0, 6)).toEqual([
      '--user',
      '--net',
      '--',
      'python3',
      '-I',
      '-c',
    ]);
    expect(there.calls[0].args.at(-1)).toBe(SCRIPT);
    await expect(
      local({ code: 1, stdout: '' }).recogniser.ready(),
    ).resolves.toBe(false);
  });

  it('refuses a relative script path', () => {
    expect(() => new LocalParakeetRecogniser('recognise.py')).toThrow();
  });
});

describe('choosing the recogniser at start-up', () => {
  const runs = (code: number) => {
    const commands: string[] = [];
    const run = async (command: string) => {
      commands.push(command);
      return { code, stdout: '' };
    };
    return { commands, run };
  };

  it('uses the script inside the worker image when RECOGNISER_SCRIPT names it, and the Podman image otherwise (REQ-TRN-018)', async () => {
    const script = runs(0);
    await expect(
      readyRecogniser({ script: '/opt/recogniser/recognise.py' }, script.run),
    ).resolves.toBeInstanceOf(LocalParakeetRecogniser);
    expect(script.commands).toEqual(['unshare']);
    const image = runs(0);
    await expect(
      readyRecogniser({ image: IMAGE }, image.run),
    ).resolves.toBeInstanceOf(ParakeetRecogniser);
    expect(image.commands).toEqual(['podman']);
  });

  it('stops the start-up, saying what is missing, when the recogniser cannot run here (REQ-TRN-018)', async () => {
    await expect(
      readyRecogniser({ script: '/opt/recogniser/recognise.py' }, runs(1).run),
    ).rejects.toThrow('recognise.py or its Python packages are missing');
    await expect(
      readyRecogniser({ image: IMAGE }, runs(1).run),
    ).rejects.toThrow('the recogniser image is not on this machine');
  });
});

describe('the recogniser’s answer', () => {
  it.each([
    ['an extra key', { language: 'en', segments: [], extra: 1 }],
    ['a language that isn’t a code', { language: 'English', segments: [] }],
    ['no segment list', { language: 'en', segments: {} }],
    [
      'a segment ending before it starts',
      { language: 'en', segments: [{ start: 2, end: 1, text: 'a' }] },
    ],
    [
      'a negative time',
      { language: 'en', segments: [{ start: -1, end: 1, text: 'a' }] },
    ],
    [
      'a time that is a string',
      { language: 'en', segments: [{ start: '0', end: 1, text: 'a' }] },
    ],
    [
      'a segment without text',
      { language: 'en', segments: [{ start: 0, end: 1 }] },
    ],
    ['a list', []],
  ])('refuses %s (REQ-TRN-007)', (_, value) => {
    expect(() => parseRecognition(JSON.stringify(value))).toThrow();
  });
});

it('never puts the recogniser’s words in an error, so none can reach a log', () => {
  const words = 'Something personal said in the story';
  const thrown = [
    () => parseRecognition(words),
    () =>
      parseRecognition(
        `{"language":"en","segments":[{"start":0,"end":1,"text":"${words}"}],"x":1}`,
      ),
  ].map((f) => {
    try {
      f();
      return '';
    } catch (err) {
      return String(err instanceof Error ? `${err.message} ${err.stack}` : err);
    }
  });
  expect(thrown.every((t) => t !== '' && !t.includes('personal'))).toBe(true);
});

describe('running a command', () => {
  const node = process.execPath;

  it('keeps its output and exit status', async () => {
    await expect(
      runCommand(node, ['-e', 'process.stdout.write("hi"); process.exit(3)'], {
        timeoutMs: 10_000,
        maxStdout: 100,
      }),
    ).resolves.toEqual({ code: 3, stdout: 'hi' });
  });

  it('stops a command whose output is over the limit', async () => {
    const r = await runCommand(
      node,
      [
        '-e',
        'process.stdout.write("x".repeat(1000)); setTimeout(() => {}, 5000)',
      ],
      { timeoutMs: 10_000, maxStdout: 100 },
    );
    expect(r.code).toBeNull();
  });

  it('says when the command isn’t installed', async () => {
    const r = await runCommand('/nonexistent/podman', [], {
      timeoutMs: 10_000,
      maxStdout: 100,
    });
    expect(r.startError).toBe('ENOENT');
  });
});
