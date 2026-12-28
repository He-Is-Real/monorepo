/**
 * The media worker's own Google identity (Joel, 2026-11-08): a certificate from our
 * authority instead of anyone's gcloud login. On a developer's PC it is set up once with
 * `tools/scripts/worker-identity.sh enrol <machine>`, and the worker renews it itself. On a worker
 * machine the certificate agent (apps/worker-agent) enrols and renews it, and the worker only
 * reads it (IDENTITY_RENEWAL=agent): two renewers of one certificate would refuse each other's
 * next renewal ("newest only").
 */
import { readFile } from 'node:fs/promises';
import {
  idTokens,
  serviceAccountClient,
  httpRequestCertificate,
  MAX_TIMER_MS,
  startRenewal,
  defaultIdentityDir,
  IdentityStore,
} from '@heisreal/worker-identity/client';
import { StartError } from '../stop-reason';

/** Default: a new key and certificate every 6 hours (Joel, 2026-11-08). */
const DEFAULT_RENEW_HOURS = 6;

export async function workerIdentity(
  log: (entry: Record<string, unknown>) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  serviceAccount: string;
  idToken: (audience: string) => Promise<string>;
  /** Authorised calls to Google APIs as media-worker (its log lines). */
  google: ReturnType<typeof serviceAccountClient>;
  stop: () => void;
}> {
  const store = new IdentityStore(defaultIdentityDir(env));
  const info = await store.info();
  const credentials = JSON.parse(
    await readFile(store.credentialsPath, 'utf8'),
  ) as Record<string, unknown>;
  const idToken = idTokens(credentials, info.serviceAccount);
  const google = serviceAccountClient(credentials);
  const renewal = env['IDENTITY_RENEWAL'] ?? 'worker';
  if (renewal === 'agent') {
    return {
      serviceAccount: info.serviceAccount,
      idToken,
      google,
      stop: () => undefined,
    };
  }
  if (renewal !== 'worker') {
    throw new StartError('IDENTITY_RENEWAL must be worker or agent');
  }
  const hours = Number(env['IDENTITY_RENEW_HOURS'] ?? DEFAULT_RENEW_HOURS);
  // Node's timers hold at most about 24.8 days (MAX_TIMER_MS); refuse more at start-up.
  if (!(hours > 0 && hours * 3600_000 <= MAX_TIMER_MS)) {
    throw new StartError(
      `IDENTITY_RENEW_HOURS must be more than 0 and at most ${Math.floor(MAX_TIMER_MS / 3600_000)}`,
    );
  }
  const signer = URL.parse(info.signerUrl);
  if (signer?.protocol !== 'https:')
    throw new StartError(
      "the signing service's address (signerUrl in identity.json) must be https",
    );
  const stop = startRenewal({
    store,
    requestCertificate: httpRequestCertificate(info.signerUrl, () =>
      idToken(signer.origin),
    ),
    intervalMs: hours * 3600_000,
    log,
  });
  return {
    serviceAccount: info.serviceAccount,
    idToken,
    google,
    stop,
  };
}
