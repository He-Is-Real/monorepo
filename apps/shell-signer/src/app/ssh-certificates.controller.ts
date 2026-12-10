import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import { requestEvent } from '@heisreal/http';
import { randomInt, type KeyObject } from 'node:crypto';
import { callerIdentity, type IdTokenVerifier } from './caller';
import {
  AUTHORITY,
  CLOCK_SKEW_MS,
  EXTENSIONS,
  LIFETIME_MS,
  PRINCIPAL,
  SHELL_CONFIG,
  type ShellSignerConfig,
  SIGNER,
  VERIFIER,
} from './config';
import {
  BadPublicKey,
  type DerSigner,
  MAX_PUBLIC_KEY_LENGTH,
  parseEd25519PublicKey,
  signUserCertificate,
} from './ssh';

/** The authority's public key, read once from Cloud KMS (or a test key). */
export type AuthorityKey = () => Promise<KeyObject>;

function parse(body: unknown): Buffer | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return null;
  const fields = body as Record<string, unknown>;
  // Only publicKey (the contract's additionalProperties: false): no lifetime or name can be asked for.
  if (Object.keys(fields).join() !== 'publicKey') return null;
  const key = fields['publicKey'];
  if (typeof key !== 'string' || key.length > MAX_PUBLIC_KEY_LENGTH)
    return null;
  try {
    return parseEd25519PublicKey(key);
  } catch (err) {
    if (err instanceof BadPublicKey) return null;
    throw err;
  }
}

const problem = (status: HttpStatus, code: string, title: string) =>
  new HttpException({ type: 'about:blank', title, status, code }, status);

/**
 * Serial numbers: milliseconds since 1970 times 1000 plus a random 0–999, so they rise with
 * time, two certificates in the same millisecond still differ, and the number stays exact in
 * JSON (below 2^53 until the year 2255).
 */
const serialAt = (now: Date) =>
  BigInt(now.getTime()) * 1000n + BigInt(randomInt(1000));

/**
 * The shell signer's one route (CWA-5 B; WES-3 A, Joel 2026-12-07): a developer's throwaway public key in,
 * a 10-minute OpenSSH certificate out, for this environment's machines only. Cloud Run lets only
 * the accounts OpenTofu gave run.invoker reach it; the route checks the same list again. The
 * caller chooses neither the lifetime nor whose name is on it: the key id is the email Google
 * signed in, the principal is always `developer`.
 */
@Controller('v1/ssh-certificates')
export class SshCertificatesController {
  constructor(
    @Inject(SHELL_CONFIG) private readonly config: ShellSignerConfig,
    @Inject(SIGNER) private readonly sign: DerSigner,
    @Inject(AUTHORITY) private readonly authority: AuthorityKey,
    @Inject(VERIFIER) private readonly verify: IdTokenVerifier,
  ) {}

  /**
   * The caller's email when it is on the list; otherwise logs why not and refuses. The reason
   * and the header's shape are for us (the logs); the caller only learns "refused".
   */
  private async allowedCaller(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<string> {
    const event = requestEvent();
    const caller = await callerIdentity(
      {
        authorization:
          typeof headers['authorization'] === 'string'
            ? headers['authorization']
            : undefined,
        'x-serverless-authorization': headers['x-serverless-authorization'],
      },
      this.verify,
      this.config.onCloudRun,
    );
    if ('email' in caller) {
      event?.set({ user: { email: caller.email } });
      if (this.config.callers.has(caller.email)) return caller.email;
    }
    event?.set({ ssh_certificate: { identity_header: caller.shape } });
    event?.fail(
      {
        type: 'refused',
        code: 'shell_refused',
        message: 'refused' in caller ? caller.refused : 'not an allowed caller',
      },
      'refused',
    );
    throw problem(HttpStatus.FORBIDDEN, 'shell_refused', 'Forbidden');
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async issue(
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ): Promise<{ certificate: string; serial: number; validBefore: string }> {
    const event = requestEvent();
    event?.set({
      action: 'ssh_certificate.issue',
      ssh_certificate: { environment: this.config.environment },
    });
    const email = await this.allowedCaller(headers);
    const publicKey = parse(body);
    if (!publicKey) {
      event?.fail({ type: 'validation', code: 'bad_request' }, 'input_refused');
      throw problem(HttpStatus.BAD_REQUEST, 'bad_request', 'Bad request');
    }
    const now = new Date();
    const validBefore = new Date(now.getTime() + LIFETIME_MS);
    const serial = serialAt(now);
    let certificate: string;
    try {
      certificate = await signUserCertificate(
        {
          publicKey,
          serial,
          keyId: email,
          principals: [PRINCIPAL],
          validAfter: new Date(now.getTime() - CLOCK_SKEW_MS),
          validBefore,
          extensions: EXTENSIONS,
          authority: await this.authority(),
        },
        this.sign,
      );
    } catch (err) {
      // Cloud KMS unreachable or refusing, or a signature that doesn't match shell-ca: a plain
      // server error (WES-3 names no code for it). Our own words here; the filter writes the
      // error line with the stack.
      event?.fail({
        type: 'signing',
        code: 'signing_failed',
        message: 'shell-ca could not sign the certificate',
      });
      throw err;
    }
    // Who, which environment, the serial and the expiry (CWA-8l). Never the certificate.
    event?.set({
      ssh_certificate: {
        serial: serial.toString(),
        valid_before: validBefore.toISOString(),
      },
    });
    return {
      certificate,
      serial: Number(serial),
      validBefore: validBefore.toISOString(),
    };
  }
}
