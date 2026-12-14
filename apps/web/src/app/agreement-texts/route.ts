import type { NextRequest } from 'next/server';
import { agreementRequest, readAgreementTexts } from '@/lib/agreement-texts';
import { routeAnswer } from '@/lib/route-answers';

/**
 * `GET /agreement-texts?document=…&from=…`: a text to agree to, as the agreement step shows it
 * (`AgreementTexts`, lib/agreement-texts.ts), which web's server reads from api-public-read like
 * every page (D32). A plain GET rather than a server action, like `/more-stories`: Next runs
 * server actions one at a time, so one with no answer would hold Try again behind it, while the
 * browser cancels this request when it gives up. The browser sends its reference as the
 * `traceparent`, so this request's event (started in proxy.ts) carries the reference the step
 * shows if it fails. Anyone can call it, so its input is checked again here: a text or version
 * that isn't one is a 400; texts the API doesn't give are a 503, naming the restart's estimate
 * when the database is restarting (lib/route-answers.ts). The browser shows a plain 503 or a 400
 * as the generic message.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const from = sp.get('from');
  const asked = agreementRequest(
    sp.get('document'),
    from === null ? null : /^\d{1,9}$/.test(from) ? Number(from) : undefined,
  );
  if (!asked) return routeAnswer.badRequest();
  const texts = await readAgreementTexts(asked);
  if (!texts.ok) return routeAnswer.unavailable(texts.restartingSeconds);
  return routeAnswer.json(texts);
}
