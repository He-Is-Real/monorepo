const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Answers for web's own GET routes that the browser reads (`/agreement-texts`, `/heart-cards`,
 * `/card-player`; lib/load-answered.ts reads them). Never kept.
 */
export const routeAnswer = {
  json: (body: unknown) => Response.json(body, { headers: NO_STORE }),
  /** Input that isn't what the browser sends. */
  badRequest: () => new Response(null, { status: 400, headers: NO_STORE }),
  notFound: () => new Response(null, { status: 404, headers: NO_STORE }),
  /**
   * api-public-read didn't give what was asked. When it said the database is restarting, the
   * browser gets the seconds to wait, in the APIs' own words (`service_restarting`,
   * `retryAfterSeconds`), so it can count down (REQ-ERR-020, REQ-ERR-025).
   */
  unavailable: (restartingSeconds?: number) =>
    restartingSeconds === undefined
      ? new Response(null, { status: 503, headers: NO_STORE })
      : Response.json(
          { code: 'service_restarting', retryAfterSeconds: restartingSeconds },
          { status: 503, headers: NO_STORE },
        ),
};
