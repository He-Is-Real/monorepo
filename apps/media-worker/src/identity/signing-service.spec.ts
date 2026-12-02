import { signingService } from './signing-service';

/**
 * What `worker-identity.sh enrol` reads from the signing service's Cloud Run description
 * (`gcloud run services describe cert-signer --format=json`): the settings OpenTofu deployed,
 * and the https address the machine's certificate requests then go to.
 */
describe('the signing service’s description, as enrol reads it', () => {
  const description = (url: unknown, env?: unknown[]) =>
    JSON.stringify({
      apiVersion: 'serving.knative.dev/v1',
      kind: 'Service',
      metadata: { name: 'cert-signer' },
      spec: {
        template: {
          spec: {
            containers: [
              {
                image: 'europe-west2-docker.pkg.dev/p/r/cert-signer@sha256:abc',
                env: env ?? [
                  { name: 'ALLOWED_MACHINES', value: 'joel-pc, spare' },
                  { name: 'CERTIFICATE_LIFETIME_HOURS', value: '24' },
                  {
                    name: 'SOME_SECRET',
                    valueFrom: { secretKeyRef: { key: 'latest', name: 's' } },
                  },
                ],
              },
            ],
          },
        },
      },
      status: url === undefined ? {} : { url },
    });

  it('reads the first container’s settings and the https address', () => {
    const { settings, url } = signingService(
      description('https://cert-signer-abc123-nw.a.run.app'),
    );
    expect(url).toBe('https://cert-signer-abc123-nw.a.run.app');
    expect([...settings]).toEqual([
      ['ALLOWED_MACHINES', 'joel-pc, spare'],
      ['CERTIFICATE_LIFETIME_HOURS', '24'],
      // A setting from a secret has no value here: enrol treats it as missing.
      ['SOME_SECRET', ''],
    ]);
  });

  it('reads a service with no settings as one with none', () => {
    expect(
      signingService(description('https://cert-signer-abc123-nw.a.run.app', []))
        .settings.size,
    ).toBe(0);
  });

  it.each([
    ['no address yet (still deploying)', undefined],
    ['an http address', 'http://cert-signer-abc123-nw.a.run.app'],
    ['an address with a path', 'https://cert-signer-abc123-nw.a.run.app/v1'],
    ['an address with a port', 'https://cert-signer.example:8443'],
    ['an address that isn’t text', 42],
  ])('refuses a service with %s', (_, url) => {
    expect(() => signingService(description(url))).toThrow(
      'the signing service has no https address yet',
    );
  });

  it('refuses input that isn’t a description', () => {
    expect(() =>
      signingService('ERROR: (gcloud.run.services.describe)'),
    ).toThrow();
  });
});
