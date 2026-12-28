import { Logger } from '@nestjs/common';
import {
  REFRESH_RETRY_MS,
  SecretAccessor,
  SecretsService,
} from './secrets.service';

function fakeClient(payloads: Record<string, string | Uint8Array | null>) {
  const accessSecretVersion = vi.fn(async ({ name }: { name: string }) => {
    if (!(name in payloads)) throw new Error(`NOT_FOUND: ${name}`);
    const data = payloads[name];
    return [{ payload: data === null ? {} : { data } }];
  });
  return {
    client: { accessSecretVersion } as unknown as SecretAccessor,
    accessSecretVersion,
  };
}

const NAME = 'projects/heisreal-dev/secrets/db-pass/versions/latest';

describe('SecretsService', () => {
  it('caches successful reads', async () => {
    const { client, accessSecretVersion } = fakeClient({ [NAME]: 'x' });
    const secrets = new SecretsService(client, 'heisreal-dev');
    await secrets.get('db-pass');
    await secrets.get('db-pass');
    expect(accessSecretVersion).toHaveBeenCalledTimes(1);
  });

  it('reads a secret again once it is older than maxAgeMs (a rotated value is picked up)', async () => {
    vi.useFakeTimers();
    try {
      const payloads: Record<string, string> = { [NAME]: 'old' };
      const { client } = fakeClient(payloads);
      const secrets = new SecretsService(client, 'heisreal-dev');
      const get = () => secrets.get('db-pass', 'latest', { maxAgeMs: 1000 });
      expect(await get()).toBe('old');
      payloads[NAME] = 'new';
      vi.advanceTimersByTime(999);
      expect(await get()).toBe('old');
      vi.advanceTimersByTime(1);
      expect(await get()).toBe('new');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the last good value when a refresh fails, and tries again shortly after', async () => {
    vi.useFakeTimers();
    try {
      const payloads: Record<string, string> = { [NAME]: 'good' };
      const { client, accessSecretVersion } = fakeClient(payloads);
      const secrets = new SecretsService(client, 'heisreal-dev');
      const get = () => secrets.get('db-pass', 'latest', { maxAgeMs: 1000 });
      expect(await get()).toBe('good');
      delete payloads[NAME]; // Secret Manager fails from now on
      vi.advanceTimersByTime(1000);
      expect(await get()).toBe('good');
      expect(accessSecretVersion).toHaveBeenCalledTimes(2);
      // Not tried again before the wait is over, then tried again.
      vi.advanceTimersByTime(REFRESH_RETRY_MS - 1);
      expect(await get()).toBe('good');
      expect(accessSecretVersion).toHaveBeenCalledTimes(2);
      payloads[NAME] = 'rotated';
      vi.advanceTimersByTime(1);
      expect(await get()).toBe('rotated');
      expect(accessSecretVersion).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<[string, () => Promise<unknown>, string]>([
    [
      'Google refuses',
      () => Promise.reject(Object.assign(new Error('zq-words'), { code: 7 })),
      'code 7',
    ],
    ['nobody answers', () => new Promise(() => undefined), 'no answer in time'],
    [
      'the answer has no value',
      async () => [{ payload: {} }],
      'answered without a value',
    ],
    [
      'something else fails',
      () =>
        Promise.reject(Object.assign(new Error('zq-words'), { code: 'zq' })),
      'no code',
    ],
  ])(
    'says in fixed words why a refresh failed, never quoting its message, when %s',
    async (_what, answer, reason) => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const accessSecretVersion = vi
          .fn()
          .mockResolvedValueOnce([{ payload: { data: 'good' } }])
          .mockImplementation(answer);
        const secrets = new SecretsService(
          { accessSecretVersion } as unknown as SecretAccessor,
          'heisreal-dev',
          20,
        );
        const get = () => secrets.get('db-pass', 'latest', { maxAgeMs: 0 });
        await get();
        expect(await get()).toBe('good');
        expect(warn.mock.calls).toEqual([
          [
            `Refreshing secret ${NAME} failed (${reason}); keeping the last value`,
          ],
        ]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('fails a first read that fails, with nothing cached to fall back on', async () => {
    vi.useFakeTimers();
    try {
      const payloads: Record<string, string> = {};
      const { client } = fakeClient(payloads);
      const secrets = new SecretsService(client, 'heisreal-dev');
      const get = () => secrets.get('db-pass', 'latest', { maxAgeMs: 1000 });
      await expect(get()).rejects.toThrow('NOT_FOUND');
      payloads[NAME] = 'fixed';
      expect(await get()).toBe('fixed'); // the next call reads again, no wait
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cache failures', async () => {
    const { client, accessSecretVersion } = fakeClient({});
    const secrets = new SecretsService(client, 'heisreal-dev');
    await expect(secrets.get('db-pass')).rejects.toThrow('NOT_FOUND');
    await expect(secrets.get('db-pass')).rejects.toThrow('NOT_FOUND');
    expect(accessSecretVersion).toHaveBeenCalledTimes(2);
  });

  it('fails instead of hanging when Secret Manager does not answer', async () => {
    const client = {
      accessSecretVersion: vi.fn(() => new Promise(() => undefined)),
    } as unknown as SecretAccessor;
    const secrets = new SecretsService(client, 'heisreal-dev', 20);
    await expect(secrets.get('db-pass')).rejects.toThrow(
      `Reading secret ${NAME} timed out after 20ms`,
    );
  });

  it('rejects an empty payload', async () => {
    const { client } = fakeClient({ [NAME]: null });
    const secrets = new SecretsService(client, 'heisreal-dev');
    await expect(secrets.get('db-pass')).rejects.toThrow('has no payload');
  });
});
