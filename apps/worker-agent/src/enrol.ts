/**
 * One enrolment try (CWA-4, WES-2): sign name, environment and time with the machine key, ask the
 * environment's worker-enrol, and on a certificate check it and install it as the machine's
 * identity. Never logs a key, proof or certificate.
 */
import { createPublicKey, type KeyObject, X509Certificate } from 'node:crypto';
import { enrolmentRequest, keySha256 } from '@heisreal/worker-identity';
import {
  credentialConfig,
  IdentityStore,
} from '@heisreal/worker-identity/client';
import { type Environment, identityInfo } from './environments';
import { writeAtomic } from './files';
import { type AgentPaths, agentSettingsPath, environmentPath } from './paths';

export type EnrolResult =
  | {
      kind: 'enrolled';
      environment: string;
      notAfter: Date;
      renewEveryHours: number;
    }
  | { kind: 'refused' }
  | { kind: 'failed'; code: string };

/** Asks one environment. */
export async function askToEnrol(
  env: Environment,
  machine: string,
  key: KeyObject,
  fetcher: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<
  | {
      kind: 'certificate';
      certificate: string;
      environment: string;
      renewEveryHours: number;
    }
  | { kind: 'refused' }
  | { kind: 'failed'; code: string }
> {
  let res: Response;
  try {
    res = await fetcher(`${env.enrolUrl}/v1/enrolments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(
        enrolmentRequest(env.environment, machine, key, now),
      ),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { kind: 'failed', code: 'unreachable' };
  }
  if (res.status === 403) return { kind: 'refused' };
  if (res.status !== 201)
    return { kind: 'failed', code: `status_${res.status}` };
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const { certificate, environment, renewEveryHours } = body;
  if (
    typeof certificate !== 'string' ||
    environment !== env.environment ||
    typeof renewEveryHours !== 'number' ||
    !(renewEveryHours > 0)
  ) {
    return { kind: 'failed', code: 'bad_answer' };
  }
  return { kind: 'certificate', certificate, environment, renewEveryHours };
}

/**
 * Installs an enrol answer as the machine's identity, if it is what was asked for: our
 * environment's authority, the machine's name, the machine key. Then the environment file
 * (CWA-24) and how often to renew.
 */
export async function install(
  paths: AgentPaths,
  env: Environment,
  machine: string,
  key: KeyObject,
  answer: { certificate: string; renewEveryHours: number },
): Promise<Date> {
  const cert = new X509Certificate(answer.certificate);
  const ca = new X509Certificate(env.caCertificate);
  if (
    !cert.verify(ca.publicKey) ||
    cert.subject !== `O=He Is Real Today\nCN=${machine}` ||
    keySha256(cert.publicKey) !== keySha256(createPublicKey(key))
  ) {
    throw new Error(
      'the enrol service returned a certificate we did not ask for',
    );
  }
  const store = new IdentityStore(paths.state);
  await store.prepare();
  const info = identityInfo(env, machine);
  await store.writeInfo(
    info,
    env.caCertificate,
    credentialConfig(info, store.certificateConfigPath),
  );
  await store.install(
    key.export({ type: 'pkcs8', format: 'pem' }) as string,
    answer.certificate,
  );
  await store.remove(await store.unused());
  await writeAtomic(environmentPath(paths), `${env.environment}\n`, 0o644);
  await writeAtomic(
    agentSettingsPath(paths),
    JSON.stringify({ renewEveryHours: answer.renewEveryHours }),
    0o600,
  );
  return cert.validToDate;
}

/** Asks each environment in turn; the first that admits the machine is its environment. */
export async function enrolOnce(
  paths: AgentPaths,
  envs: Environment[],
  machine: string,
  key: KeyObject,
  fetcher: typeof fetch = fetch,
): Promise<EnrolResult> {
  let failure: EnrolResult | null = null;
  for (const env of envs) {
    const answer = await askToEnrol(env, machine, key, fetcher);
    if (answer.kind === 'refused') continue;
    if (answer.kind === 'failed') {
      failure ??= answer;
      continue;
    }
    try {
      const notAfter = await install(paths, env, machine, key, answer);
      return {
        kind: 'enrolled',
        environment: env.environment,
        notAfter,
        renewEveryHours: answer.renewEveryHours,
      };
    } catch (err) {
      failure ??= {
        kind: 'failed',
        code: err instanceof Error ? err.message : 'install_failed',
      };
    }
  }
  return failure ?? { kind: 'refused' };
}
