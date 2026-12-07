import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LogKeysModule } from '@heisreal/http';
import { SecretsModule } from '@heisreal/secrets';
import { kmsPublicKey, kmsSigner } from '@heisreal/worker-identity';
import { GoogleAuth } from 'google-auth-library';
import type { KeyObject } from 'node:crypto';
import { googleVerifier } from './caller';
import {
  AUTHORITY,
  SHELL_CONFIG,
  type ShellSignerConfig,
  shellSignerConfig,
  SIGNER,
  VERIFIER,
} from './config';
import { ShellProblemFilter } from './problem.filter';
import { SshCertificatesController } from './ssh-certificates.controller';

// This service's own account (Cloud Run's metadata server): the only one shell-ca lets sign.
const auth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloudkms'],
});
const accessToken = async () => {
  const token = await auth.getAccessToken();
  if (!token) throw new Error('no access token');
  return token;
};

@Module({
  // The log keys for the request's wide event, read before it serves (libs/http).
  imports: [SecretsModule, LogKeysModule],
  controllers: [SshCertificatesController],
  providers: [
    { provide: APP_FILTER, useClass: ShellProblemFilter },
    { provide: SHELL_CONFIG, useFactory: () => shellSignerConfig() },
    {
      provide: SIGNER,
      inject: [SHELL_CONFIG],
      useFactory: (config: ShellSignerConfig) =>
        kmsSigner(config.kmsKeyVersion, accessToken),
    },
    {
      // Read once and kept: a key version's public key never changes. A failed read is tried
      // again on the next request.
      provide: AUTHORITY,
      inject: [SHELL_CONFIG],
      useFactory: (config: ShellSignerConfig) => {
        let key: Promise<KeyObject> | undefined;
        return () =>
          (key ??= accessToken()
            .then((token) => kmsPublicKey(config.kmsKeyVersion, token))
            .catch((err: unknown) => {
              key = undefined;
              throw err;
            }));
      },
    },
    { provide: VERIFIER, useFactory: () => googleVerifier() },
  ],
})
export class AppModule {}
