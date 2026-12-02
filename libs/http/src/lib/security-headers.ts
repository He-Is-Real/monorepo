import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';

/**
 * The APIs' security headers (Joel, HDR-1 and HDR-2, 1 Dec 2026), on every answer: errors (401,
 * 404, 500, rate limits) and /health too, because it runs before every route and filter. Call it
 * in main.ts straight after `NestFactory.create`; the integration tests call it the same way.
 *
 * Helmet 8's defaults, one by one:
 * - kept: `Content-Security-Policy` (replaced by `default-src 'none'; frame-ancestors 'none'`: an
 *   answer is JSON, never a page, and no site may frame it), `Cross-Origin-Resource-Policy:
 *   same-origin` (checked only on loads without CORS, such as `<img>`; the website's calls are
 *   CORS fetches, and "Download my data" is fetched, then saved from a blob, so none is refused),
 *   `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (Helmet's default is SAMEORIGIN),
 *   no `X-Powered-By`, and `X-XSS-Protection: 0` (switches off the old browsers' filter, as
 *   OWASP advises).
 * - off: `Strict-Transport-Security` (Cloudflare's "Always Use HTTPS" forces HTTPS instead; HDR-5), and the ones that only act on pages or
 *   on retired software: `Cross-Origin-Opener-Policy`, `Origin-Agent-Cluster`, `Referrer-Policy`,
 *   `X-DNS-Prefetch-Control`, `X-Download-Options` (old Internet Explorer) and
 *   `X-Permitted-Cross-Domain-Policies` (Flash and Acrobat). `Cross-Origin-Embedder-Policy` is
 *   off by default and stays off (Stripe does not support it).
 */
export function useSecurityHeaders(app: INestApplication): void {
  // Express adds X-Powered-By before any middleware; this stops it even on answers Helmet never
  // sees (a CORS pre-check is answered before it).
  const http = app.getHttpAdapter().getInstance() as {
    disable?: (setting: string) => void;
  };
  http.disable?.('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
      originAgentCluster: false,
      referrerPolicy: false,
      strictTransportSecurity: false,
      xContentTypeOptions: true,
      xDnsPrefetchControl: false,
      xDownloadOptions: false,
      xFrameOptions: { action: 'deny' },
      xPermittedCrossDomainPolicies: false,
      xPoweredBy: true,
      xXssProtection: true,
    }),
  );
}
