/**
 * A stand-in for Google (and Axiom) inside the worker image's container, for start.image-spec.ts:
 * one TLS server on 443 for every address, answering only what the media-worker account may do
 * (infra/terraform/modules/gcp/media.tf, worker_identity.tf). Anything else gets Google's own 403,
 * as on a real worker machine. Every request is a line in /w/requests.jsonl. No packages: it runs
 * with the image's Node.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';

const account = process.env.MEDIA_WORKER_ACCOUNT;
const identity = process.env.WORKER_IDENTITY_DIR;
const inAnHour = () => new Date(Date.now() + 3600_000);
/** Set: the token service refuses the machine, with this text as its reason. */
const refusal = process.env.FAKE_GOOGLE_REFUSAL;
/** Set: this text replaces the machine's sign-in file once the worker has signed in. */
const spoiled = process.env.FAKE_GOOGLE_SPOILS_CREDENTIALS;
const base64url = (value) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** A protobuf field holding bytes (short ones: a one-byte length). */
const field = (number, bytes) =>
  Buffer.concat([Buffer.from([(number << 3) | 2, bytes.length]), bytes]);

/** The JSON (REST) calls the account may make, by address and path. */
const allowed = [
  [
    /^sts\.mtls\.googleapis\.com\/v1\/token$/,
    () => ({
      access_token: 'federated',
      issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      token_type: 'Bearer',
      expires_in: 3600,
    }),
  ],
  [
    /^iamcredentials\.mtls\.googleapis\.com\/.*:generateIdToken$/,
    () => {
      if (spoiled) writeFileSync(`${identity}/credentials.json`, spoiled);
      const exp = Math.floor(inAnHour().getTime() / 1000);
      return { token: `e30.${base64url({ email: account, exp })}.none` };
    },
  ],
  [
    /^iamcredentials\.mtls\.googleapis\.com\/.*:generateAccessToken$/,
    () => ({ accessToken: 'media-worker', expireTime: inAnHour() }),
  ],
  [/^logging\.googleapis\.com\/v2\/entries:write$/, () => ({})],
  [/\.axiom\.co\//, () => ({})],
];

const server = createSecureServer({
  key: readFileSync('/w/server.key'),
  cert: readFileSync('/w/server.pem'),
  allowHTTP1: true,
  requestCert: true,
  rejectUnauthorized: false,
});

server.on('request', (req, res) => {
  const host = req.headers[':authority'] ?? req.headers.host ?? '';
  const address = `${host.replace(/:443$/, '')}${req.url}`;
  const record = (refused) =>
    appendFileSync(
      '/w/requests.jsonl',
      `${JSON.stringify({ address, refused })}\n`,
    );
  req.on('error', () => undefined);
  res.on('error', () => undefined);

  if (req.headers['content-type']?.startsWith('application/grpc')) {
    req.resume();
    // Pub/Sub: an empty queue, the pull left open.
    if (/^pubsub\..*\/StreamingPull$/.test(address)) {
      record(false);
      res.writeHead(200, { 'content-type': 'application/grpc' });
      res.flushHeaders();
      return;
    }
    const secret = /^secretmanager\..*\/AccessSecretVersion$/.test(address);
    record(!secret);
    res.writeHead(200, { 'content-type': 'application/grpc' });
    res.addTrailers(
      secret
        ? { 'grpc-status': '0' }
        : { 'grpc-status': '7', 'grpc-message': 'permission denied' },
    );
    // AccessSecretVersionResponse { payload: { data: "secret" } }
    const message = field(2, field(1, Buffer.from('secret')));
    res.end(
      secret
        ? Buffer.concat([Buffer.from([0, 0, 0, 0, message.length]), message])
        : undefined,
    );
    return;
  }

  req.resume().on('end', () => {
    if (refusal && address.startsWith('sts.')) {
      record(true);
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: refusal,
        }),
      );
      return;
    }
    const answer = allowed.find(([pattern]) => pattern.test(address))?.[1];
    record(!answer);
    res.writeHead(answer ? 200 : 403, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        answer?.() ?? {
          error: {
            code: 403,
            message: 'The caller does not have permission',
            status: 'PERMISSION_DENIED',
          },
        },
      ),
    );
  });
});
server.listen(443, '127.0.0.1', () => appendFileSync('/w/ready', ''));
