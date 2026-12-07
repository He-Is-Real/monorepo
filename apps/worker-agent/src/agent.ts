/**
 * The certificate agent (CWA-4, CWA-8b): names the machine, makes its key, shows both on the
 * screen, enrols every 5 minutes until admitted, then renews every 6 hours through cert-signer
 * (libs/worker-identity/src/client/renewal.ts, the media worker's own renewal). When the
 * certificate has expired (a long power cut, or renewals refused) it enrols again by itself.
 */
import { createPublicKey, type KeyObject, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MAX_TRIES } from '@heisreal/logging';
import { retryLimitFields } from '@heisreal/logging/event';
import { keySha256 } from '@heisreal/worker-identity';
import {
  httpRequestCertificate,
  IdentityStore,
  idTokens,
  MAX_TIMER_MS,
  startRenewal,
} from '@heisreal/worker-identity/client';
import { enrolOnce } from './enrol';
import { type Environment, environments } from './environments';
import { readIfThere } from './files';
import { machineKey } from './machine-key';
import { machineName } from './name';
import { type AgentPaths, agentSettingsPath, environmentPath } from './paths';
import { type QrCode, qrencode, showOnScreen, type Status } from './screen';

/** How often a machine not yet admitted asks again (WES-2). */
export const ENROL_EVERY_MS = 5 * 60_000;
/** How often the agent looks whether its certificate has run out. */
export const CHECK_EVERY_MS = 60_000;
const DEFAULT_RENEW_HOURS = 6;

export type Log = (fields: Record<string, unknown>) => void;

/** Starts renewals for the installed identity; returns a stop function. */
export type StartRenewals = (
  store: IdentityStore,
  intervalMs: number,
  log: Log,
) => Promise<() => void>;

/** Renewal as the media worker does it: an ID token as media-worker, then cert-signer. */
export const googleRenewals: StartRenewals = async (store, intervalMs, log) => {
  const info = await store.info();
  const credentials = JSON.parse(
    await readFile(store.credentialsPath, 'utf8'),
  ) as Record<string, unknown>;
  const idToken = idTokens(credentials, info.serviceAccount);
  const signer = new URL(info.signerUrl);
  return startRenewal({
    store,
    requestCertificate: httpRequestCertificate(info.signerUrl, () =>
      idToken(signer.origin),
    ),
    intervalMs,
    log,
  });
};

export interface AgentOptions {
  paths: AgentPaths;
  log: Log;
  fetcher?: typeof fetch;
  qr?: QrCode;
  renewals?: StartRenewals;
  /** Waits, or ends early when the agent is stopped. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  /** WORKER_IDENTITY_RENEW_HOURS: overrides the enrol answer's interval (testing only). */
  renewHoursOverride?: number;
  signal?: AbortSignal;
}

const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** The installed certificate's expiry and environment, or null if there is none. */
async function installed(
  paths: AgentPaths,
): Promise<{ validTo: Date; environment: string } | null> {
  try {
    const cert = new X509Certificate(
      (await new IdentityStore(paths.state).current()).certificate,
    );
    const environment = (await readIfThere(environmentPath(paths)))?.trim();
    return environment ? { validTo: cert.validToDate, environment } : null;
  } catch {
    return null;
  }
}

async function renewHours(
  paths: AgentPaths,
  override?: number,
): Promise<number> {
  if (override !== undefined && override > 0) return override;
  try {
    const { renewEveryHours } = JSON.parse(
      (await readIfThere(agentSettingsPath(paths))) ?? '{}',
    ) as { renewEveryHours?: unknown };
    if (typeof renewEveryHours === 'number' && renewEveryHours > 0)
      return renewEveryHours;
  } catch {
    // The default below.
  }
  return DEFAULT_RENEW_HOURS;
}

/** First start: the name and key, and the screen. Run before the console starts. */
export async function prepare(
  paths: AgentPaths,
  qr: QrCode = qrencode,
): Promise<{ machine: string; key: KeyObject }> {
  const machine = await machineName(paths);
  const key = await machineKey(paths);
  const current = await installed(paths);
  await showOnScreen(
    paths,
    machine,
    key,
    current && current.validTo.getTime() > Date.now()
      ? { kind: 'enrolled', ...current, until: current.validTo }
      : { kind: 'starting' },
    qr,
  );
  return { machine, key };
}

interface Running {
  paths: AgentPaths;
  machine: string;
  key: KeyObject;
  log: Log;
  show: (status: Status) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  signal: AbortSignal;
}

/** Renews until the certificate runs out (or the agent stops); keeps the screen current. */
async function stayEnrolled(
  run: Running,
  current: { validTo: Date; environment: string },
  renewals: StartRenewals,
  renewHoursOverride?: number,
): Promise<void> {
  await run.show({ kind: 'enrolled', ...current, until: current.validTo });
  const hours = await renewHours(run.paths, renewHoursOverride);
  const stop = await renewals(
    new IdentityStore(run.paths.state),
    Math.min(hours * 3600_000, MAX_TIMER_MS),
    run.log,
  );
  let shown = current.validTo.getTime();
  for (;;) {
    await run.sleep(CHECK_EVERY_MS);
    const latest = await installed(run.paths);
    if (run.signal.aborted) break;
    if (!latest || latest.validTo.getTime() <= run.now()) break;
    if (latest.validTo.getTime() !== shown) {
      shown = latest.validTo.getTime();
      await run.show({ kind: 'enrolled', ...latest, until: latest.validTo });
    }
  }
  stop();
}

/** One enrolment try and its line; returns the failures in a row so far. */
async function enrolStep(
  run: Running,
  envs: Environment[],
  fetcher: typeof fetch | undefined,
  failures: number,
): Promise<{ enrolled: boolean; failures: number }> {
  const { machine } = run;
  const result = await enrolOnce(run.paths, envs, machine, run.key, fetcher);
  if (result.kind === 'enrolled') {
    run.log({
      step: 'enrolled',
      machine,
      environment: result.environment,
      notAfter: result.notAfter.toISOString(),
    });
    return { enrolled: true, failures: 0 };
  }
  if (result.kind === 'refused') {
    // Waiting to be added to OpenTofu is not a failure: it asks again for as long as it takes.
    run.log({
      step: 'enrolment_waiting',
      machine,
      key_sha256: keySha256(createPublicKey(run.key)),
    });
    await run.show({ kind: 'waiting' });
    return { enrolled: false, failures: 0 };
  }
  const tries = failures + 1;
  run.log({
    // Finding the way back is exempt from the retries rule: it keeps trying, and is loud from
    // the third failure in a row.
    ...(tries >= MAX_TRIES
      ? retryLimitFields({
          what: 'worker_enrolment',
          tries,
          then: 'keeps_trying',
        })
      : {}),
    step: 'enrolment_failed',
    machine,
    code: result.code,
  });
  await run.show({ kind: 'unreachable' });
  return { enrolled: false, failures: tries };
}

export async function runAgent(options: AgentOptions): Promise<void> {
  const { paths, log } = options;
  const qr = options.qr ?? qrencode;
  const signal = options.signal ?? new AbortController().signal;
  const sleep = options.sleep ?? realSleep;
  const { machine, key } = await prepare(paths, qr);
  const envs = await environments(paths.environments);
  const run: Running = {
    paths,
    machine,
    key,
    log,
    show: (status) =>
      showOnScreen(paths, machine, key, status, qr).catch(() => undefined),
    sleep: (ms) => sleep(ms, signal),
    now: options.now ?? Date.now,
    signal,
  };
  log({
    step: 'agent_started',
    machine,
    key_sha256: keySha256(createPublicKey(key)),
  });
  let failures = 0;
  let expiryLogged = false;
  while (!signal.aborted) {
    const current = await installed(paths);
    if (current && current.validTo.getTime() <= run.now() && !expiryLogged) {
      // A long power cut, or renewals refused: enrol again (CWA-8b).
      log({
        step: 'certificate_expired',
        machine,
        notAfter: current.validTo.toISOString(),
      });
      expiryLogged = true;
    }
    if (current && current.validTo.getTime() > run.now()) {
      failures = 0;
      expiryLogged = false;
      await stayEnrolled(
        run,
        current,
        options.renewals ?? googleRenewals,
        options.renewHoursOverride,
      );
      continue;
    }
    const step = await enrolStep(run, envs, options.fetcher, failures);
    failures = step.failures;
    if (!step.enrolled) await run.sleep(ENROL_EVERY_MS);
  }
}
