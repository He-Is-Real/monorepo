import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import { currentEvent } from '@heisreal/logging/event';
import {
  checkEnrolment,
  type EnrolmentRefusal,
  EnrolmentRefused,
  isFreshProof,
  issueWorkerCertificate,
  keySha256,
  newestOf,
  type NewestRecords,
  type ParsedEnrolment,
  parseEnrolment,
  type Signer,
} from '@heisreal/worker-identity';
import { X509Certificate } from 'node:crypto';
import { ENROL_CONFIG, type EnrolConfig, NEWEST, SIGNER } from './config';

const problem = (status: HttpStatus, title: string, code?: string) =>
  new HttpException(
    { type: 'about:blank', title, status, ...(code ? { code } : {}) },
    status,
  );

/** A refusal: the reason goes on the request's event, the caller learns only "refused". */
function refused(reason: EnrolmentRefusal): HttpException {
  currentEvent()?.set({ step: 'enrolment_refused', reason });
  return problem(HttpStatus.FORBIDDEN, 'Forbidden', 'enrolment_refused');
}

/** KMS or the records bucket failed: nothing is handed out. */
function unavailable(reason: string): HttpException {
  currentEvent()?.set({ step: 'enrolment_failed', reason });
  return problem(HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable');
}

/**
 * The enrol route (CWA-4, WES-2): a machine proves it holds the key listed for its name in
 * OpenTofu and gets its first certificate, or a new one after its certificate ran out (a long
 * power cut; CWA-8b). The certificate is for the machine key itself; the machine's first renewal
 * through cert-signer moves it to a fresh key.
 *
 * Every refusal is the same `403 enrolment_refused`; the reason is in the request's wide event,
 * with the machine name and its key's SHA-256 and nothing else the caller sent (the body is
 * never logged: configure.ts). tools/scripts/worker-pending.sh reads those refusals.
 *
 * The new certificate becomes the machine's newest, so any older line of renewals (a copied key
 * enrolling elsewhere, CWS-4) is refused at its next renewal. Each proof is accepted once: the
 * record keeps its signedAt, and a proof not signed later is refused as a replay.
 */
@Controller('v1/enrolments')
export class EnrolmentsController {
  constructor(
    @Inject(ENROL_CONFIG) private readonly config: EnrolConfig,
    @Inject(SIGNER) private readonly signer: Signer,
    @Inject(NEWEST) private readonly newest: NewestRecords,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async enrol(@Body() body: unknown): Promise<{
    certificate: string;
    environment: string;
    renewEveryHours: number;
  }> {
    currentEvent()?.set({ action: 'worker.enrol' });
    const request = parseEnrolment(body);
    if (!request) {
      throw problem(HttpStatus.BAD_REQUEST, 'Bad request', 'bad_request');
    }
    currentEvent()?.set({
      machine: request.machine,
      key_sha256: keySha256(request.key),
    });
    const now = new Date();
    try {
      checkEnrolment(
        request,
        this.config.machines,
        this.config.environment,
        now,
      );
    } catch (err) {
      if (!(err instanceof EnrolmentRefused)) throw err;
      throw refused(err.reason);
    }
    // Each proof is good once (enrolment.ts): signed later than the last one accepted.
    const record = await this.newest
      .read(request.machine)
      .catch(() => Promise.reject(unavailable('record_unavailable')));
    if (!isFreshProof(request, record?.enrolledAt)) throw refused('replayed');
    const issued = await this.issue(request, now, record?.generation ?? '0');
    currentEvent()?.set({
      step: 'enrolment_issued',
      notAfter: issued.notAfter.toISOString(),
    });
    return {
      certificate: issued.certificate,
      environment: this.config.environment,
      renewEveryHours: this.config.renewEveryHours,
    };
  }

  /**
   * Signs the certificate and records it as the machine's newest, only if nobody wrote the
   * record since it was read (generation): of two sends of one proof, one wins.
   */
  private async issue(
    request: ParsedEnrolment,
    now: Date,
    generation: string,
  ): Promise<{ certificate: string; notAfter: Date }> {
    const issued = await issueWorkerCertificate(
      {
        machine: request.machine,
        publicKey: request.key,
        ca: this.config.ca,
        lifetimeHours: this.config.lifetimeHours,
        now,
      },
      this.signer,
    ).catch(() => Promise.reject(unavailable('signing_failed')));
    const won = await this.newest
      .write(
        request.machine,
        newestOf(
          new X509Certificate(issued.certificate),
          undefined,
          request.signedAt,
        ),
        generation,
      )
      .catch(() => Promise.reject(unavailable('record_unavailable')));
    if (!won) throw refused('replayed');
    return issued;
  }
}
