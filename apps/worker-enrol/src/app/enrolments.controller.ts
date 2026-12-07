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
  EnrolmentRefused,
  issueWorkerCertificate,
  keySha256,
  newestOf,
  type NewestRecords,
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
 * The new certificate becomes the machine's newest, unconditionally, so any older line of
 * renewals (a copied key enrolling elsewhere, CWS-4) is refused at its next renewal.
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
    const event = currentEvent();
    event?.set({ action: 'worker.enrol' });
    const request = parseEnrolment(body);
    if (!request) {
      throw problem(HttpStatus.BAD_REQUEST, 'Bad request', 'bad_request');
    }
    const { machine } = request;
    const key_sha256 = keySha256(request.key);
    event?.set({ machine, key_sha256 });
    const now = new Date();
    try {
      checkEnrolment(request, this.config.machines, now);
    } catch (err) {
      if (!(err instanceof EnrolmentRefused)) throw err;
      event?.set({ step: 'enrolment_refused', reason: err.reason });
      throw problem(HttpStatus.FORBIDDEN, 'Forbidden', 'enrolment_refused');
    }
    const unavailable = (reason: string) => {
      event?.set({ step: 'enrolment_failed', reason });
      return problem(HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable');
    };
    let issued: { certificate: string; notAfter: Date };
    try {
      issued = await issueWorkerCertificate(
        {
          machine,
          publicKey: request.key,
          ca: this.config.ca,
          lifetimeHours: this.config.lifetimeHours,
          now,
        },
        this.signer,
      );
    } catch {
      throw unavailable('signing_failed');
    }
    try {
      await this.newest.write(
        machine,
        newestOf(new X509Certificate(issued.certificate)),
      );
    } catch {
      throw unavailable('record_unavailable');
    }
    event?.set({
      step: 'enrolment_issued',
      notAfter: issued.notAfter.toISOString(),
    });
    return {
      certificate: issued.certificate,
      environment: this.config.environment,
      renewEveryHours: this.config.renewEveryHours,
    };
  }
}
