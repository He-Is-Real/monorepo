// Regression probes for web's token boundary (apps/web/eslint.config.mjs), from #44's
// reviews: each forbidden pattern must give a no-restricted-* error, and the patterns web needs
// must stay clean. Run by the `lint` target (`lint-rules`). The rules are a guardrail against
// honest mistakes, not a security boundary: code review is the other half.
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const eslint = new ESLint({ cwd: dirname(fileURLToPath(import.meta.url)) });

async function restricted(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages
    .filter((m) => m.ruleId?.startsWith('no-restricted-'))
    .map((m) => m.message);
}

const ROUTE = 'src/app/probe/route.ts';
const PROXY = 'src/proxy.ts';
const MIDDLEWARE = 'src/middleware.ts';
const PAGE = 'src/app/probe/page.tsx';
// The one carve-out (M2): the browser-only api-user client may build request headers and read
// response headers, and nothing else is relaxed there.
const API_USER_CLIENT = 'src/lib/api-user.ts';
// The second carve-out (rate limiting, logging): x-forwarded-for, user-agent, traceparent and
// next-router-prefetch by name, nothing else.
const VISITOR_ADDRESS = 'src/lib/visitor-address.ts';
// The third carve-out (LGG-1): Clerk's __client_uat cookie and its suffixed copy, by name, nothing
// else.
const SIGNED_IN = 'src/lib/signed-in.ts';
// The fourth carve-out (PH1): next/headers' cookies(), handed to signedIn and nothing else.
const SIGNED_IN_HINT = 'src/lib/signed-in-hint.ts';
const HINT_IMPORTS = `import { cookies } from 'next/headers';\nimport { signedIn } from '@/lib/signed-in';\n`;
const HINT = `${HINT_IMPORTS}export const looks = async () => signedIn({ cookies: await cookies() });`;
const CLIENT_UAT_READS = `type R = { cookies: { get(n: string): { value: string } | undefined } };\nexport const a = (request: R, suffix: string) => [request.cookies.get('__client_uat')?.value, request.cookies.get(\`__client_uat_\${suffix}\`)?.value];`;
const FORWARDED_FOR = `export const ip = (request: { headers: Headers }) => request.headers.get('x-forwarded-for');`;
const CLIENT_CALL = `const h = new Headers(); h.set('Authorization', 'Bearer t'); export const call = async () => { const r = await fetch('https://api-user.example/v1/account', { headers: h }); return r.headers.get('ETag'); };`;

const forbidden = [
  ['the signed-in hint’s cookies() anywhere but its own file', PAGE, HINT],
  ['the signed-in hint’s cookies() in the signed-in file', SIGNED_IN, HINT],
  [
    'reading a cookie in the signed-in hint file',
    SIGNED_IN_HINT,
    `${HINT_IMPORTS}export const s = async () => (await cookies()).get('theme');`,
  ],
  [
    'every cookie in the signed-in hint file',
    SIGNED_IN_HINT,
    `${HINT_IMPORTS}export const s = async () => (await cookies()).getAll();`,
  ],
  [
    'keeping the cookies in the signed-in hint file',
    SIGNED_IN_HINT,
    `${HINT_IMPORTS}export const s = async () => { const jar = await cookies(); return jar; };`,
  ],
  [
    'handing the cookies to anything else in the signed-in hint file',
    SIGNED_IN_HINT,
    `${HINT_IMPORTS}export const s = async (f: (r: unknown) => void) => f({ cookies: await cookies() });`,
  ],
  [
    'cookies() under another name in the signed-in hint file',
    SIGNED_IN_HINT,
    `import { cookies as c } from 'next/headers'; export const s = () => c();`,
  ],
  [
    'all of next/headers in the signed-in hint file',
    SIGNED_IN_HINT,
    `import * as h from 'next/headers'; export const s = () => h;`,
  ],
  [
    'passing cookies() on from the signed-in hint file',
    SIGNED_IN_HINT,
    `export { cookies } from 'next/headers';`,
  ],
  [
    'headers() in the signed-in hint file',
    SIGNED_IN_HINT,
    `import { headers } from 'next/headers'; export const s = () => headers();`,
  ],
  [
    'reading __client_uat anywhere but the signed-in file',
    PROXY,
    CLIENT_UAT_READS,
  ],
  [
    'the session cookie in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }) => request.cookies.get('__session');`,
  ],
  [
    'any other cookie by name in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }) => request.cookies.get('theme');`,
  ],
  [
    'a cookie by a variable name in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }, name: string) => request.cookies.get(name);`,
  ],
  [
    'another suffixed cookie in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }, x: string) => request.cookies.get(\`__session_\${x}\`);`,
  ],
  [
    'a longer name built from __client_uat_ in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }, x: string, y: string) => request.cookies.get(\`__client_uat_\${x}\${y}\`);`,
  ],
  [
    'every cookie in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: { getAll(): unknown[] } }) => request.cookies.getAll();`,
  ],
  [
    'checking a cookie with has() in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: Map<string, unknown> }) => request.cookies.has('__client_uat');`,
  ],
  [
    'the whole cookies object in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { cookies: unknown }) => request.cookies;`,
  ],
  [
    'the cookie header in the signed-in file',
    SIGNED_IN,
    `export const s = (request: { headers: Headers }) => request.headers.get('cookie');`,
  ],
  [
    'document.cookie in the signed-in file',
    SIGNED_IN,
    `export const c = () => document.cookie;`,
  ],
  [
    'reading x-forwarded-for anywhere but the visitor-address file',
    PROXY,
    FORWARDED_FOR,
  ],
  [
    'another header in the visitor-address file',
    VISITOR_ADDRESS,
    `export const ua = (request: { headers: Headers }) => request.headers.get('referer');`,
  ],
  [
    'a header by a variable name in the visitor-address file',
    VISITOR_ADDRESS,
    `export const h = (request: { headers: Headers }, name: string) => request.headers.get(name);`,
  ],
  [
    'another header from a plain header object in the visitor-address file',
    VISITOR_ADDRESS,
    `export const c = (request: { headers: Record<string, string> }) => request.headers.cookie;`,
  ],
  [
    'the whole headers object in the visitor-address file',
    VISITOR_ADDRESS,
    `export const all = (request: { headers: Headers }) => request.headers;`,
  ],
  [
    'cookies in the visitor-address file',
    VISITOR_ADDRESS,
    `export const c = (request: { cookies: unknown }) => request.cookies;`,
  ],
  [
    'static import of next/headers',
    ROUTE,
    `import { cookies } from 'next/headers'; export const x = cookies;`,
  ],
  [
    '@clerk/nextjs/server',
    ROUTE,
    `import { auth } from '@clerk/nextjs/server'; export const x = auth;`,
  ],
  [
    '@clerk/backend',
    PROXY,
    `import { verifyToken } from '@clerk/backend'; export const x = verifyToken;`,
  ],
  [
    'dynamic import of next/headers',
    ROUTE,
    `export async function GET() { const h = await import('next/headers'); return Response.json(h); }`,
  ],
  [
    'dynamic import of a Clerk server SDK',
    MIDDLEWARE,
    `export async function middleware() { return import('@clerk/nextjs/server'); }`,
  ],
  [
    'require of next/headers',
    ROUTE,
    `const h = require('next/headers'); export default h;`,
  ],
  [
    'headers of a parameter with any name',
    ROUTE,
    `export function GET(incoming: Request) { return Response.json([...incoming.headers]); }`,
  ],
  [
    'headers in the proxy',
    PROXY,
    `export function proxy(r: Request) { const h = r.headers; return h; }`,
  ],
  [
    'cookies of a NextRequest',
    MIDDLEWARE,
    `export function middleware(r: { cookies: unknown }) { return r.cookies; }`,
  ],
  ['document.cookie', PAGE, `export const c = () => document.cookie;`],
  [
    'reading a token by name',
    PAGE,
    `export const t = (m: Map<string, string>) => m.get('__session');`,
  ],
  [
    'fetch options in a variable',
    ROUTE,
    `export async function GET() { const init = { method: 'GET' }; return fetch('https://api.example', init); }`,
  ],
  [
    'fetch headers in a variable',
    ROUTE,
    `export async function GET() { const h = { a: 'b' }; return fetch('https://api.example', { headers: h }); }`,
  ],
  [
    'spread fetch options',
    ROUTE,
    `export async function GET() { const o = {}; return fetch('https://api.example', { ...o }); }`,
  ],
  [
    'spread into fetch headers',
    ROUTE,
    `export async function GET() { const h = {}; return fetch('https://api.example', { headers: { ...h, accept: 'x' } }); }`,
  ],
  [
    'the api-user client’s headers anywhere but its own file',
    'src/lib/other-client.ts',
    CLIENT_CALL,
  ],
  [
    'the api-user client’s headers in a component',
    'src/components/probe.tsx',
    CLIENT_CALL,
  ],
  [
    'next/headers in the api-user client',
    API_USER_CLIENT,
    `export const x = () => import('next/headers');`,
  ],
  [
    'cookies in the api-user client',
    API_USER_CLIENT,
    `export const c = () => document.cookie;`,
  ],
  [
    'reading a token by name in the api-user client',
    API_USER_CLIENT,
    `export const t = (h: Headers) => h.get('authorization');`,
  ],
];

const allowed = [
  [
    'the signed-in hint file handing the cookies to signedIn (PH1)',
    SIGNED_IN_HINT,
    HINT,
  ],
  [
    'the signed-in file reading __client_uat and its suffixed copy (LGG-1)',
    SIGNED_IN,
    CLIENT_UAT_READS,
  ],
  [
    'the visitor-address file reading x-forwarded-for (the rate-limit carve-out)',
    VISITOR_ADDRESS,
    FORWARDED_FOR,
  ],
  [
    'the visitor-address file reading the user agent and trace (the logging carve-out)',
    VISITOR_ADDRESS,
    `export const f = (request: { headers: Headers }) => [request.headers.get('user-agent'), request.headers.get('traceparent'), request.headers.get('next-router-prefetch')];\nexport const t = (request: { headers: Record<string, string> }) => request.headers.traceparent;`,
  ],
  [
    'a literal fetch with literal headers (server render from api-public-read)',
    ROUTE,
    `export async function GET() { return fetch('https://api.example/v1/stories/x', { headers: { accept: 'application/json' }, cache: 'no-store' }); }`,
  ],
  [
    'the browser sending its own token (M2)',
    'src/components/probe.tsx',
    `'use client';\nexport const call = (token: string) => fetch('https://api-user.example/v1/account', { headers: { Authorization: \`Bearer \${token}\` } });`,
  ],
  [
    'response headers through an init object',
    PROXY,
    `import { NextResponse } from 'next/server';\nexport function proxy() { return NextResponse.next({ headers: { 'X-Robots-Tag': 'noindex, nofollow' } }); }`,
  ],
  [
    'the api-user client building its headers and reading ETag (the carve-out)',
    API_USER_CLIENT,
    `'use client';\n${CLIENT_CALL}`,
  ],
  [
    'a fetch with only a URL',
    ROUTE,
    `export async function GET() { return fetch('https://api.example'); }`,
  ],
];

describe('web token boundary (D32)', () => {
  for (const [name, path, code] of forbidden) {
    it(`refuses ${name}`, async () => {
      const messages = await restricted(code, path);
      assert.ok(messages.length > 0, `no diagnostic for: ${code}`);
      assert.ok(
        messages.every((m) => m.includes('D32')),
        messages.join('\n'),
      );
    });
  }
  for (const [name, path, code] of allowed) {
    it(`allows ${name}`, async () => {
      assert.deepEqual(await restricted(code, path), []);
    });
  }
});
