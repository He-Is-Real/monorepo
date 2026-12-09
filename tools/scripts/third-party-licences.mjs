#!/usr/bin/env node
// Writes the site's third-party licence notices to the file given, as plain text. `web:prune`
// writes it into the deployed site's public files, so it is served at /third-party-licences.txt
// beside the code it covers: the minifier drops every comment, licence comments included, so the
// notices can't travel inside the bundles. Each licence is read whole from the file kept beside
// the copied code, the one copy in the repo; nothing links to the page.
//   node tools/scripts/third-party-licences.mjs apps/web/dist/apps/web/public/third-party-licences.txt
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

/** Code copied into the site from elsewhere, with the licence file kept beside it. */
const NOTICES = [
  {
    name: 'Lucide 0.564.0 (https://lucide.dev)',
    use: "the paths of the site's line icons",
    licence: 'libs/web-ui/src/icon.LICENSE',
  },
];

const [out] = process.argv.slice(2);
if (!out) {
  console.error('usage: third-party-licences.mjs <output file>');
  process.exit(1);
}

const rule = '='.repeat(72);
const text = [
  'Third-party notices',
  '',
  'Parts of this website are copied from the open-source projects below, under their',
  'licences. Each licence follows in full.',
  ...NOTICES.flatMap(({ name, use, licence }) => [
    '',
    rule,
    `${name}: ${use}`,
    rule,
    '',
    readFileSync(resolve(root, licence), 'utf8').trimEnd(),
  ]),
  '',
].join('\n');

mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(resolve(out), text);
