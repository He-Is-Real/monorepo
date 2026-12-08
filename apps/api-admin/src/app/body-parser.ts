import type { BodyParserOptions } from '@heisreal/http';
import { MAX_CONTENT } from './legal-documents/legal-documents.controller';

/**
 * The largest JSON body api-admin reads: a legal text's longest version (plan 4e) in the worst
 * JSON escaping (6 bytes, `\uXXXX`, per UTF-16 unit), and the command around it. Express's
 * default (100 KiB) would refuse long documents the editor allows with 413.
 */
export const JSON_BODY_LIMIT = MAX_CONTENT * 6 + 1024;

/**
 * api-admin's body parsers (libs/http `bodyParsers`, applied in the app module after the
 * `staffRefused` limit): JSON with the bounded limit above, also reading JSON Merge Patch (a
 * `PATCH` body is `application/merge-patch+json`, e.g. a block-list entry's note), and forms.
 */
export const BODY_PARSERS: BodyParserOptions = {
  json: {
    limit: JSON_BODY_LIMIT,
    type: ['application/json', 'application/merge-patch+json'],
  },
};
