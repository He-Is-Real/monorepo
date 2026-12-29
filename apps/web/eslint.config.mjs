import nextEslintPluginNext from '@next/eslint-plugin-next';
import nx from '@nx/eslint-plugin';
import webUi from '@heisreal/web-ui/eslint';
import baseConfig from '../../eslint.config.mjs';
import { a11yWarnings } from '../../tools/eslint/a11y.mjs';
import {
  aliasEscapePatterns,
  aliasEscapeSelectors,
  serverEntryPointPaths,
  serverEntryPointSelectors,
} from '../../tools/eslint/server-entry-points.mjs';

// Clerk runs in the browser only. Its session cookie reaches web's server incidentally
// (same origin), but web never reads, logs, stores or forwards it, or any request header that
// could carry a token. These rules enforce that in all of web's code. One named exception reads a
// cookie: whether Clerk's `__client_uat` is set (LGG-1, the third carve-out below, which the fourth
// uses for the header).
// A guardrail against honest mistakes, not a security boundary: code review is the other half
// (direction REQ-DIR-007 in docs/system/direction.md). Its probes are in eslint-token-boundary.test.mjs.
const BANNED_MODULES =
  '/^(next\\u002Fheaders|@clerk\\u002F(nextjs|backend))(\\u002F.*)?$/';
const tokenBoundary =
  'D32: web never reads, logs, stores or forwards cookies or tokens';

// Everywhere, the carve-out below included: no next/headers or Clerk server SDK, however
// loaded, and no reading cookies or tokens by name.
const MODULE_SELECTORS = [
  {
    // import('next/headers'), import('@clerk/nextjs/server')…
    selector: `ImportExpression[source.value=${BANNED_MODULES}]`,
    message: `${tokenBoundary}: no dynamic import of next/headers or Clerk server SDKs.`,
  },
  {
    selector: `CallExpression[callee.name="require"][arguments.0.value=${BANNED_MODULES}]`,
    message: `${tokenBoundary}: no require of next/headers or Clerk server SDKs.`,
  },
  {
    // headers.get('cookie'), cookies.get('__session'), searchParams.get('authorization')…
    selector:
      'CallExpression[callee.property.name=/^(get|getAll|has)$/][arguments.0.value=/^(cookie|authorization|__session|__clerk_db_jwt)$/i]',
    message: `${tokenBoundary}: don't read cookies or tokens.`,
  },
];

// Everywhere but the carve-out: no headers read, forwarded or built from variables.
const TOKEN_SELECTORS = [
  {
    // x.headers, x.cookies, document.cookie, on any object: request headers can't be read,
    // forwarded or logged. Response headers are set through init objects
    // (`NextResponse.next({ headers: { ... } })`), which this allows.
    selector: 'MemberExpression[property.name=/^(headers|cookies?)$/]',
    message: `${tokenBoundary}: no .headers or .cookies access.`,
  },
  {
    // fetch(url, options): the options must be an object literal, never a variable
    selector:
      'CallExpression[callee.name="fetch"][arguments.length>1]:not([arguments.1.type="ObjectExpression"])',
    message: `${tokenBoundary}: pass fetch an object literal of options.`,
  },
  {
    // fetch(url, { headers: something }): only literal headers, never forwarded ones
    selector:
      'CallExpression[callee.name="fetch"] > ObjectExpression > Property[key.name="headers"]:not([value.type="ObjectExpression"])',
    message: `${tokenBoundary}: pass fetch an object literal of headers, never forwarded ones.`,
  },
  {
    selector:
      'CallExpression[callee.name="fetch"] > ObjectExpression > SpreadElement',
    message: `${tokenBoundary}: no spread fetch options (they could carry request headers).`,
  },
  {
    selector:
      'CallExpression[callee.name="fetch"] > ObjectExpression > Property[key.name="headers"] > ObjectExpression > SpreadElement',
    message: `${tokenBoundary}: no spread in fetch headers (they could be forwarded ones).`,
  },
];

// The one reviewed carve-out (M2, apps/web/README.md): web's browser-only api-user client sends
// the person's own Clerk token to api-user and reads api-user's response headers (ETag,
// Location), so it builds request headers and reads `.headers`. It is 'use client' and refuses
// to run on the server; cookies and every other rule above still apply to it.
const API_USER_CLIENT = 'src/lib/api-user.ts';

// The second carve-out (rate limiting, Joel 2026-11-21; logging, Joel
// 22–24 Nov 2026; apps/web/README.md): the proxy's counter key is the visitor's address, and the
// request's wide event carries the address, the browser's user agent and the trace Google's front
// end gives it. So this one file may read exactly these request headers, by their literal names:
// `x-forwarded-for`, `user-agent`, `traceparent` and `next-router-prefetch`, as
// `<request>.headers.get('<name>')`, and the trace of a request Next reports an error on as
// `<request>.headers.traceparent`. Every other `.headers` or `.cookies` use stays refused there,
// as do all the other rules.
const VISITOR_ADDRESS = 'src/lib/visitor-address.ts';
const FORWARDED_FOR_ONLY = {
  selector:
    'MemberExpression[property.name=/^(headers|cookies?)$/]:not(CallExpression[arguments.length=1][arguments.0.value=/^(x-forwarded-for|user-agent|traceparent|next-router-prefetch)$/] > MemberExpression.callee[property.name="get"] > MemberExpression.object[property.name="headers"]):not(MemberExpression[property.name="traceparent"] > MemberExpression.object[property.name="headers"])',
  message: `${tokenBoundary}: this file may read only the x-forwarded-for, user-agent, traceparent and next-router-prefetch headers, by name.`,
};

// The third carve-out (LGG-1 A, Joel 2026-12-02; apps/web/README.md): the signed-in hint on the
// website's page events. This one file may read Clerk's `__client_uat` cookie and its suffixed copy,
// by name only: `<request>.cookies.get('__client_uat')` and
// `<request>.cookies.get(`__client_uat_${suffix}`)`. The value is never logged, stored or
// forwarded. Every other `.cookies` or `.headers` use (another name, a name in a variable,
// `getAll`, the session cookie) stays refused there, as do all the other rules.
const SIGNED_IN = 'src/lib/signed-in.ts';
const COOKIES_GET =
  'MemberExpression.callee[property.name="get"] > MemberExpression.object[property.name="cookies"]';
const CLIENT_UAT_ONLY = {
  selector: `MemberExpression[property.name=/^(headers|cookies?)$/]:not(CallExpression[arguments.length=1][arguments.0.value="__client_uat"] > ${COOKIES_GET}):not(CallExpression[arguments.length=1][arguments.0.type="TemplateLiteral"][arguments.0.quasis.length=2][arguments.0.quasis.0.value.raw="__client_uat_"][arguments.0.quasis.1.value.raw=""] > ${COOKIES_GET})`,
  message: `${tokenBoundary}: this file may read only the __client_uat cookie and its suffixed copy, by name.`,
};

// The fourth carve-out (PH1; apps/web/README.md): the same look at `__client_uat`, for the room the
// header holds until the browser knows who is looking. This one file may import `cookies` from
// next/headers, under its own name, and only hand what it gives to `signedIn` (the third carve-out):
// `signedIn({ cookies: await cookies() })`. Every other use of it, and `headers` and `draftMode`,
// stay refused there, as do all the other rules.
const SIGNED_IN_HINT = 'src/lib/signed-in-hint.ts';
const COOKIES_TO_SIGNED_IN_ONLY = {
  selector:
    'Identifier[name="cookies"]:not(ImportSpecifier[imported.name="cookies"][local.name="cookies"] > Identifier):not(Property[computed=false] > Identifier.key):not(CallExpression[callee.name="signedIn"][arguments.length=1] > ObjectExpression[properties.length=1] > Property[key.name="cookies"] > AwaitExpression > CallExpression[arguments.length=0] > Identifier.callee), ImportSpecifier[imported.name="cookies"][local.name!="cookies"], ImportNamespaceSpecifier, ExportAllDeclaration, ExportNamedDeclaration[source]',
  message: `${tokenBoundary}: this file may only hand the request's cookies to signedIn, which reads __client_uat alone.`,
};

/** The refused imports; `nextHeaders` is the rule for next/headers. */
const restrictedImports = (nextHeaders) => [
  'error',
  {
    paths: [
      { name: 'next/headers', ...nextHeaders },
      {
        name: '@clerk/nextjs',
        message: `${tokenBoundary}: use @clerk/react in client components.`,
      },
      { name: '@clerk/backend', message: tokenBoundary },
      // Server-only entry points of shared libraries (tools/eslint/server-entry-points.mjs).
      ...serverEntryPointPaths,
    ],
    patterns: [
      {
        group: ['@clerk/nextjs/*', '@clerk/backend/*'],
        message: tokenBoundary,
      },
      ...aliasEscapePatterns,
    ],
  },
];

export default [
  { plugins: { '@next/next': nextEslintPluginNext } },
  ...nx.configs['flat/react-typescript'],
  ...baseConfig,
  {
    ignores: ['.next/**/*', '**/out-tsc'],
  },
  // The web library's checks (libs/web-ui/eslint): text boxes are its Input and Textarea, and
  // colours are the theme's meaning names, never raw ones.
  ...webUi.configs.pages,
  // jsx-a11y's recommended rules, as warnings only (WC7, tools/eslint/a11y.mjs).
  ...a11yWarnings,
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs'],
    // Specs and e2e tests never ship and may inspect responses; the rules cover everything that
    // runs in web.
    ignores: [
      '**/*.spec.ts',
      '**/*.spec.tsx',
      'e2e/**',
      'eslint-token-boundary.test.mjs',
    ],
    rules: {
      'no-restricted-imports': restrictedImports({
        message: `${tokenBoundary}: no cookies(), headers() or draftMode().`,
      }),
      'no-restricted-syntax': [
        'error',
        ...MODULE_SELECTORS,
        ...serverEntryPointSelectors,
        ...aliasEscapeSelectors,
        ...TOKEN_SELECTORS,
      ],
    },
  },
  // e2e tests take `test` from e2e/policy-watch.ts, which fails a test when the browser reports that the
  // page policy would refuse a load (HDR-3).
  {
    files: ['e2e/**/*.ts'],
    ignores: ['e2e/policy-watch.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@playwright/test',
              importNames: ['test'],
              message:
                "Import test from './policy-watch', which fails on page policy refusals.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [API_USER_CLIENT],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...MODULE_SELECTORS,
        ...serverEntryPointSelectors,
        ...aliasEscapeSelectors,
        {
          selector: 'MemberExpression[property.name=/^cookies?$/]',
          message: `${tokenBoundary}: no .cookies access.`,
        },
      ],
    },
  },
  {
    files: [VISITOR_ADDRESS],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...MODULE_SELECTORS,
        ...serverEntryPointSelectors,
        ...aliasEscapeSelectors,
        FORWARDED_FOR_ONLY,
        ...TOKEN_SELECTORS.slice(1),
      ],
    },
  },
  {
    files: [SIGNED_IN],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...MODULE_SELECTORS,
        ...serverEntryPointSelectors,
        ...aliasEscapeSelectors,
        CLIENT_UAT_ONLY,
        ...TOKEN_SELECTORS.slice(1),
      ],
    },
  },
  {
    files: [SIGNED_IN_HINT],
    rules: {
      'no-restricted-imports': restrictedImports({
        allowImportNames: ['cookies'],
        message: `${tokenBoundary}: no headers() or draftMode().`,
      }),
      'no-restricted-syntax': [
        'error',
        ...MODULE_SELECTORS,
        ...serverEntryPointSelectors,
        ...aliasEscapeSelectors,
        COOKIES_TO_SIGNED_IN_ONLY,
        ...TOKEN_SELECTORS,
      ],
    },
  },
];
