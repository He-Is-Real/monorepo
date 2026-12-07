/**
 * The environments a machine may enrol in (CWA-24): one public file each in the image, under
 * /usr/lib/worker-identity/environments/ (infra/worker-os/rootfs). A machine tries each enrol
 * address and joins the one that admits it; the enrol answer names it. Nothing here is secret
 * (CWA-19): addresses, Google's public identifiers and the authority's certificate.
 */
import { X509Certificate } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IdentityInfo } from '@heisreal/worker-identity/client';

export interface Environment {
  /** dev or prod: what the enrol service answers, and signs into the proof. */
  environment: string;
  /** worker-enrol's address. */
  enrolUrl: string;
  project: string;
  projectNumber: string;
  pool: string;
  provider: string;
  /** The account a certificate acts as (media-worker). */
  serviceAccount: string;
  /** cert-signer's address (renewals). */
  signerUrl: string;
  /** The authority's certificate (PEM): what every certificate must be signed by. */
  caCertificate: string;
}

const HTTPS = /^https:\/\/[a-z0-9.-]+$/;

function check(env: Environment, file: string): Environment {
  const fields: (keyof Environment)[] = [
    'environment',
    'enrolUrl',
    'project',
    'projectNumber',
    'pool',
    'provider',
    'serviceAccount',
    'signerUrl',
    'caCertificate',
  ];
  for (const field of fields) {
    if (typeof env[field] !== 'string' || !env[field]) {
      throw new Error(`${file} has no ${field}`);
    }
  }
  if (!HTTPS.test(env.enrolUrl) || !HTTPS.test(env.signerUrl)) {
    throw new Error(`${file}: the addresses must be https`);
  }
  if (!new X509Certificate(env.caCertificate).ca) {
    throw new Error(`${file}: caCertificate is not an authority`);
  }
  return env;
}

export async function environments(dir: string): Promise<Environment[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  return Promise.all(
    files.map(async (file) =>
      check(
        JSON.parse(await readFile(join(dir, file), 'utf8')) as Environment,
        file,
      ),
    ),
  );
}

export function identityInfo(env: Environment, machine: string): IdentityInfo {
  return {
    machine,
    project: env.project,
    projectNumber: env.projectNumber,
    pool: env.pool,
    provider: env.provider,
    serviceAccount: env.serviceAccount,
    signerUrl: env.signerUrl,
  };
}
