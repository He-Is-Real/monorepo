import { loadImagesZone } from './images-zone';

/**
 * The images zone's settings, as api-user and api-admin read them at start-up: off without the
 * password's secret name; on, every setting must be right and the password readable, or the
 * service doesn't start (rather than sign uploads or deletes nobody can use).
 */
describe('the images zone’s settings', () => {
  const on = {
    BUNNY_STORAGE_PASSWORD_SECRET: 'bunny-storage-password',
    BUNNY_STORAGE_ZONE: 'heisreal-images',
    BUNNY_STORAGE_S3_HOST: 'uk-s3.storage.bunnycdn.com',
    BUNNY_STORAGE_S3_REGION: 'uk',
  };
  const secrets = (password: string | Error) => {
    const read: string[] = [];
    return {
      read,
      get: async (name: string) => {
        read.push(name);
        if (password instanceof Error) throw password;
        return password;
      },
    };
  };

  it('is off, reading no secret, without the password’s secret name', async () => {
    for (const secret of [undefined, '', '  ']) {
      const s = secrets('zone-password');
      expect(
        await loadImagesZone(s, {
          ...on,
          BUNNY_STORAGE_PASSWORD_SECRET: secret,
        }),
      ).toBeNull();
      expect(s.read).toEqual([]);
    }
  });

  it('is on with the settings, trimmed, and the password read from the named secret', async () => {
    const s = secrets(' zone-password\n');
    expect(
      await loadImagesZone(s, {
        ...on,
        BUNNY_STORAGE_ZONE: ' heisreal-images ',
      }),
    ).toEqual({
      name: 'heisreal-images',
      password: 'zone-password',
      host: 'uk-s3.storage.bunnycdn.com',
      region: 'uk',
    });
    expect(s.read).toEqual(['bunny-storage-password']);
  });

  it.each([
    ['BUNNY_STORAGE_PASSWORD_SECRET', 'projects/p/secrets/x'],
    ['BUNNY_STORAGE_ZONE', undefined],
    ['BUNNY_STORAGE_ZONE', 'Heisreal_Images'],
    ['BUNNY_STORAGE_S3_HOST', 'localhost'],
    ['BUNNY_STORAGE_S3_HOST', 'https://uk-s3.storage.bunnycdn.com'],
    ['BUNNY_STORAGE_S3_REGION', ''],
    ['BUNNY_STORAGE_S3_REGION', 'uk/1'],
  ])(
    'stops the start-up when %s is %j, reading no secret',
    async (name, value) => {
      const s = secrets('zone-password');
      await expect(loadImagesZone(s, { ...on, [name]: value })).rejects.toThrow(
        'The images zone needs BUNNY_STORAGE_PASSWORD_SECRET',
      );
      expect(s.read).toEqual([]);
    },
  );

  it('stops the start-up when the password is empty or can’t be read', async () => {
    await expect(loadImagesZone(secrets(' \n'), on)).rejects.toThrow(
      'Secret bunny-storage-password is empty',
    );
    await expect(
      loadImagesZone(secrets(new Error('PERMISSION_DENIED')), on),
    ).rejects.toThrow('PERMISSION_DENIED');
  });
});
