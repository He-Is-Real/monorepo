import type { NextRequest } from 'next/server';
import {
  getLegalDocumentVersion,
  legalRestartWait,
  CONSENT_DOCUMENTS,
} from '@/lib/legal';
import { renderLegalMarkdown } from '@/lib/markdown';
import { routeAnswer } from '@/lib/route-answers';

/**
 * `GET /legal-text?document=…&version=…`: one version of a legal text or the sharing
 * principles, rendered, for a fold that reads it when opened (components/legal/version-text.tsx).
 * Web's server reads it from api-public-read, as `/agreement-texts` does. Anyone can call it, so its input is checked: a text
 * or version that isn't one is a 400, a version never saved a 404.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const document = CONSENT_DOCUMENTS.find((d) => d === sp.get('document'));
  const version = sp.get('version') ?? '';
  if (!document || !/^(0|[1-9]\d{0,8})$/.test(version))
    return routeAnswer.badRequest();
  let text;
  try {
    text = await getLegalDocumentVersion(document, Number(version));
  } catch (err) {
    return routeAnswer.unavailable(legalRestartWait(err));
  }
  if (!text) return routeAnswer.notFound();
  return routeAnswer.json({
    html: renderLegalMarkdown(text.content, { topLevel: 3 }),
  });
}
