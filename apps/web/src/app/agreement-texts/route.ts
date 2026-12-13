import type { NextRequest } from 'next/server';
import { agreementRequest, readAgreementTexts } from '@/lib/agreement-texts';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * `GET /agreement-texts?document=…&from=…`: a text to agree to, as the agreement step shows it
 * (`AgreementTexts`, lib/agreement-texts.ts), which web's server reads from api-public-read like
 * every page (D32). A plain GET rather than a server action, like `/more-stories`: Next runs
 * server actions one at a time, so one with no answer would hold Try again behind it, while the
 * browser cancels this request when it gives up. The browser sends its reference as the
 * `traceparent`, so this request's event (started in proxy.ts) carries the reference the step
 * shows if it fails. Anyone can call it, so its input is checked again here: a text or version
 * that isn't one is a 400; texts the API doesn't give are a 503. The browser shows either as the
 * generic message.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const from = sp.get('from');
  const asked = agreementRequest(
    sp.get('document'),
    from === null ? null : /^\d{1,9}$/.test(from) ? Number(from) : undefined,
  );
  if (!asked) return new Response(null, { status: 400, headers: NO_STORE });
  const texts = await readAgreementTexts(asked);
  if (!texts.ok) return new Response(null, { status: 503, headers: NO_STORE });
  return Response.json(texts, { headers: NO_STORE });
}
