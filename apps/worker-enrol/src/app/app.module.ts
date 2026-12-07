import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LogKeysModule, RateLimitModule, RateLimits } from '@heisreal/http';
import { SecretsModule } from '@heisreal/secrets';
import { GoogleAuth } from 'google-auth-library';
import {
  ENROL_CONFIG,
  type EnrolConfig,
  enrolConfig,
  NEWEST,
  outsideCalls,
  SIGNER,
} from './config';
import { EnrolmentsController } from './enrolments.controller';
import { ProblemFilter } from './problem.filter';

// This service's own account (Cloud Run's metadata server).
const auth = new GoogleAuth({
  scopes: [
    'https://www.googleapis.com/auth/cloudkms',
    'https://www.googleapis.com/auth/devstorage.read_write',
  ],
});
const accessToken = async () => {
  const token = await auth.getAccessToken();
  if (!token) throw new Error('no access token');
  return token;
};

@Module({
  // The log keys for the request's wide event, read before it serves (libs/http).
  imports: [SecretsModule, LogKeysModule, RateLimitModule.forRoot()],
  controllers: [EnrolmentsController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: ENROL_CONFIG, useFactory: () => enrolConfig() },
    {
      // The authority's KMS key, which OpenTofu lets this account sign with.
      provide: SIGNER,
      inject: [ENROL_CONFIG],
      useFactory: (config: EnrolConfig) =>
        outsideCalls(config, accessToken).signer,
    },
    {
      // Each machine's newest certificate: the same records cert-signer renews from.
      provide: NEWEST,
      inject: [ENROL_CONFIG],
      useFactory: (config: EnrolConfig) =>
        outsideCalls(config, accessToken).newest,
    },
  ],
})
export class AppModule implements NestModule {
  constructor(private readonly rateLimits: RateLimits) {}

  // Each address may try 10 times a minute (WES-5; the group in libs/http limits.ts). No health
  // route here: nothing calls one (Cloud Run's start-up probe is a TCP check).
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(this.rateLimits.for('enrolments'))
      .forRoutes(EnrolmentsController);
  }
}
