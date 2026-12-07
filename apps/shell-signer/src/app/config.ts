import { KMS_KEY_VERSION } from '@heisreal/worker-identity';

/**
 * The signer's settings, all from OpenTofu (infra/terraform/modules/gcp/shell_signer.tf). The
 * lifetime, the principal and the extensions are code, not settings (CWA-5: they change only by a
 * merge).
 */
export interface ShellSignerConfig {
  /** The shell-ca Cloud KMS key version (EC P-256) for this environment. */
  kmsKeyVersion: string;
  /** `dev` or `prod`: written in the log line; each environment has its own shell-ca. */
  environment: 'dev' | 'prod';
  /** Google emails (lower case) that may have a certificate; the same list holds run.invoker. */
  callers: ReadonlySet<string>;
  /**
   * Running on Cloud Run (it sets `K_SERVICE`): only then is a token whose signature Cloud Run
   * removed trusted (caller.ts).
   */
  onCloudRun: boolean;
}

export const SHELL_CONFIG = Symbol('SHELL_CONFIG');
export const SIGNER = Symbol('SIGNER');
export const AUTHORITY = Symbol('AUTHORITY');
export const VERIFIER = Symbol('VERIFIER');

/** 10 minutes to start a shell (CWA-5, WES-3). An open shell stays open. */
export const LIFETIME_MS = 10 * 60_000;
/** Accepted from a minute before signing, for a machine whose clock is a little ahead. */
export const CLOCK_SKEW_MS = 60_000;
/** The account on every machine that a certificate logs in as (WES-3; root through sudo, CWA-8k). */
export const PRINCIPAL = 'developer';
/** A shell with a terminal; no forwarding of ports, agents or X11. */
export const EXTENSIONS = ['permit-pty'] as const;

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

function env(source: NodeJS.ProcessEnv, name: string): string {
  const value = source[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
}

/** Reads and checks the settings; a bad one stops the service at start-up. */
export function shellSignerConfig(
  source: NodeJS.ProcessEnv = process.env,
): ShellSignerConfig {
  const kmsKeyVersion = env(source, 'KMS_KEY_VERSION');
  if (!KMS_KEY_VERSION.test(kmsKeyVersion)) {
    throw new Error('KMS_KEY_VERSION is malformed');
  }
  const environment = env(source, 'SHELL_ENVIRONMENT');
  if (environment !== 'dev' && environment !== 'prod') {
    throw new Error('SHELL_ENVIRONMENT is neither dev nor prod');
  }
  // Empty is a real setting (nobody may have a shell); absent is a broken deployment.
  const list = source['ALLOWED_CALLERS'];
  if (list === undefined) throw new Error('ALLOWED_CALLERS is missing');
  const callers = new Set(
    list
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
  for (const email of callers) {
    if (!EMAIL.test(email))
      throw new Error('ALLOWED_CALLERS holds a malformed email');
  }
  return {
    kmsKeyVersion,
    environment,
    callers,
    onCloudRun: Boolean(source['K_SERVICE']),
  };
}
