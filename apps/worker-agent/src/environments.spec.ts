import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { environments } from './environments';

const root = join(__dirname, '../../..');

describe("the image's environment files (CWA-19, CWA-24)", () => {
  it('dev trusts the authority OpenTofu trusts, and names dev services by their Cloud Run addresses', async () => {
    const [dev] = await environments(
      join(root, 'infra/worker-os/rootfs/usr/lib/worker-identity/environments'),
    );
    const committed = await readFile(
      join(root, 'infra/terraform/live/dev/gcp/worker-ca.pem'),
      'utf8',
    );
    expect(dev.environment).toBe('dev');
    expect(dev.caCertificate.trim()).toBe(committed.trim());
    expect(dev.enrolUrl).toBe(
      `https://worker-enrol-${dev.projectNumber}.europe-west2.run.app`,
    );
    expect(dev.signerUrl).toBe(
      `https://cert-signer-${dev.projectNumber}.europe-west2.run.app`,
    );
    expect(dev.serviceAccount).toBe(
      `media-worker@${dev.project}.iam.gserviceaccount.com`,
    );
  });
});
