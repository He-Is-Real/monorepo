import { generateKeyPairSync, sign, X509Certificate } from 'node:crypto';
import { makeCaCertificate, publicKeyLine } from '@heisreal/worker-identity';
import { enrolConfig } from './config';

const p256 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

async function caPem() {
  const { publicKey, privateKey } = p256();
  return makeCaCertificate(
    {
      commonName: 'test authority',
      publicKey,
      notBefore: new Date('2026-01-01T00:00:00Z'),
      notAfter: new Date('2036-01-01T00:00:00Z'),
    },
    async (data) =>
      sign('sha256', data, { key: privateKey, dsaEncoding: 'der' }),
  );
}

async function settings(overrides: Record<string, string | undefined> = {}) {
  return {
    CA_CERTIFICATE: await caPem(),
    ENROL_MACHINES: JSON.stringify({
      'cw-3c970e1f22a4': publicKeyLine(p256().publicKey),
    }),
    CERTIFICATE_LIFETIME_HOURS: '24',
    RENEW_EVERY_HOURS: '6',
    ENVIRONMENT: 'dev',
    KMS_KEY_VERSION:
      'projects/heisreal-dev/locations/europe-west2/keyRings/worker-identity/cryptoKeys/worker-ca/cryptoKeyVersions/1',
    CERTIFICATE_RECORDS_BUCKET: 'heisreal-dev-worker-certificates',
    ...overrides,
  };
}

describe('worker-enrol settings (from OpenTofu)', () => {
  it('reads the listed machines and their keys', async () => {
    const config = enrolConfig(await settings());
    expect([...config.machines.keys()]).toEqual(['cw-3c970e1f22a4']);
    expect(config.environment).toBe('dev');
    expect(config.ca).toBeInstanceOf(X509Certificate);
  });

  it('starts with no machines listed, and then refuses everyone', async () => {
    expect(
      enrolConfig(await settings({ ENROL_MACHINES: '{}' })).machines.size,
    ).toBe(0);
  });

  it.each([
    [
      'no machine list at all',
      { ENROL_MACHINES: undefined },
      'ENROL_MACHINES is missing',
    ],
    [
      'a key that is not P-256',
      { ENROL_MACHINES: '{"cw-3c970e1f22a4":"aGVsbG8="}' },
      'malformed key',
    ],
    [
      'a malformed name',
      { ENROL_MACHINES: '{"Bad Name":"x"}' },
      'malformed name',
    ],
    [
      'an unknown environment',
      { ENVIRONMENT: 'staging' },
      'neither dev nor prod',
    ],
    [
      'a lifetime over 30 days',
      { CERTIFICATE_LIFETIME_HOURS: '721' },
      'out of range',
    ],
  ])('refuses to start with %s', async (_, overrides, message) => {
    const source = await settings(overrides);
    expect(() => enrolConfig(source)).toThrow(message);
  });
});
