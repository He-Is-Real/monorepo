import Markdown, { type MarkdownIt, type Token } from 'markdown-it';
import { proseClasses } from '@heisreal/web-ui';

// Joel, 2026-10-30; plan 4e: the one Markdown renderer for the legal texts: the privacy
// notice and terms of use on /privacy and /terms (and their earlier versions), the testimony and
// social media sharing consents where people agree to them, and the admin's live preview at
// /admin/consent, and the Get ready page's texts, so what an admin previews is exactly what everyone reads. markdown-it with raw HTML off: headings, paragraphs, **bold**,
// *italic*, lists, "> " notes, links, tables and `code`. No images, and links only to https:,
// mailto: and this site. Admins are trusted (vetted staff), so nothing else is scanned.
// Browser-safe: the admin's preview renders in the browser, the pages on the server.

/** https:, mailto:, a path on this site, or a #fragment: nothing else becomes a link. */
const SAFE_LINK = /^(https:\/\/|mailto:|\/(?!\/)|#)/i;

// The site's looks for each element: the library's prose (lint keeps text styling out of page code).
const CLASS = proseClasses;

/** The words of an inline token, without marks. */
const plain = (inline: Token | undefined): string =>
  (inline?.children ?? [])
    .filter((c) => c.type === 'text' || c.type === 'code_inline')
    .map((c) => c.content)
    .join('');

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export interface RenderOptions {
  /**
   * The level the text's top headings take: 2 under a page's own h1 (the default), 3 under a
   * section's h2 (the submit flow's steps).
   */
  topLevel?: number;
}

/** Heading levels from the page's, ids ("## Cookies {#cookies}" names its anchor; else a slug of
 * its words, each id once), and each table's caption from the heading above it. */
function shapeHeadings(tokens: Token[], topLevel: number) {
  const top = Math.min(
    ...tokens
      .filter((t) => t.type === 'heading_open')
      .map((t) => Number(t.tag.slice(1))),
  );
  const used = new Set<string>();
  let lastHeading = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'heading_open' || t.type === 'heading_close') {
      const level = Math.min(Number(t.tag.slice(1)) - top + topLevel, 6);
      t.tag = `h${level}`;
    }
    if (t.type === 'heading_open') {
      lastHeading = shapeHeading(t, tokens[i + 1], used);
    }
    if (t.type === 'table_open') t.meta = { caption: lastHeading };
  }
}

/** One heading's id and classes; returns its words. */
function shapeHeading(t: Token, inline: Token, used: Set<string>): string {
  const last = inline.children?.at(-1);
  let id = '';
  const named =
    last?.type === 'text' && /\s*\{#([\w-]+)\}\s*$/.exec(last.content);
  if (named && last) {
    id = named[1];
    last.content = last.content.slice(0, named.index);
  }
  const words = plain(inline).trim();
  id ||= slug(words);
  if (id && !used.has(id)) {
    used.add(id);
    t.attrSet('id', id);
  }
  t.attrSet('class', CLASS[t.tag as 'h2' | 'h3'] ?? CLASS.h4);
  if (Number(t.tag.slice(1)) >= 2) t.attrJoin('class', 'scroll-mt-6');
  return words;
}

/** Tables: each body cell names its column (data-label), and a row's first cell is its header. */
function shapeTables(tokens: Token[]) {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'table_open') continue;
    const table: TableState = { labels: [], body: false, row: -1, cell: 0 };
    for (
      let j = i + 1;
      j < tokens.length && tokens[j].type !== 'table_close';
      j++
    ) {
      shapeTableToken(tokens[j], tokens[j + 1], table);
    }
  }
}

/** Where a table's walk has got to. */
interface TableState {
  /** The column names, from the header row. */
  labels: string[];
  /** In the body (past the header). */
  body: boolean;
  /** The body row (from 0). */
  row: number;
  /** The next cell in the row (from 0). */
  cell: number;
}

function shapeTableToken(t: Token, next: Token, table: TableState) {
  if (t.type === 'th_open') table.labels.push(plain(next).trim());
  switch (t.type) {
    case 'thead_open':
      t.attrSet('role', 'rowgroup');
      t.attrSet('class', CLASS.thead);
      break;
    case 'tbody_open':
      table.body = true;
      t.attrSet('role', 'rowgroup');
      t.attrSet('class', CLASS.tbody);
      break;
    case 'tr_open':
      shapeRow(t, table);
      break;
    case 'th_open':
      if (!table.body) {
        t.attrs = [];
        t.attrSet('role', 'columnheader');
        t.attrSet('scope', 'col');
        t.attrSet('class', CLASS.th);
      }
      break;
    case 'td_open':
      if (table.body) shapeBodyCell(t, table);
      break;
    case 'td_close':
      if (table.body && table.cell === 1) t.tag = 'th';
      break;
  }
}

function shapeRow(t: Token, table: TableState) {
  table.cell = 0;
  t.attrSet('role', 'row');
  if (!table.body) return;
  table.row++;
  t.attrSet(
    'class',
    `${CLASS.tr} ${table.row ? CLASS.trBorder : CLASS.trFirst}`,
  );
}

function shapeBodyCell(t: Token, table: TableState) {
  t.attrs = [];
  if (table.cell === 0) {
    t.tag = 'th';
    t.attrSet('role', 'rowheader');
    t.attrSet('scope', 'row');
    t.attrSet('class', CLASS.rowheader);
  } else {
    t.attrSet('role', 'cell');
    t.attrSet('data-label', table.labels[table.cell] ?? '');
    t.attrSet('class', CLASS.cell);
  }
  table.cell++;
}

/** The class each list, list item and note takes. */
const BLOCK_CLASS: Partial<Record<string, string>> = {
  bullet_list_open: CLASS.ul,
  ordered_list_open: CLASS.ol,
  list_item_open: CLASS.li,
  blockquote_open: CLASS.blockquote,
};

/** Lists, notes, bold, code and links in the site's looks; https: links get rel="noreferrer". */
function shapeBlocksAndMarks(tokens: Token[]) {
  for (const t of tokens) {
    const cls = BLOCK_CLASS[t.type];
    if (cls) t.attrSet('class', cls);
    for (const c of t.children ?? []) {
      if (c.type === 'strong_open') c.attrSet('class', CLASS.strong);
      if (c.type === 'code_inline') c.attrSet('class', CLASS.code);
      if (c.type === 'link_open') {
        c.attrSet('class', CLASS.a);
        if (/^https:/i.test(String(c.attrGet('href') ?? '')))
          c.attrSet('rel', 'noreferrer');
      }
    }
  }
}

function create(): MarkdownIt {
  const md = new Markdown('default', {
    html: false,
    linkify: false,
    typographer: false,
  });
  md.disable(['image']);
  md.validateLink = (url) => SAFE_LINK.test(url.trim());

  md.core.ruler.push('legal_structure', (state) => {
    shapeHeadings(state.tokens, (state.env as RenderOptions).topLevel ?? 2);
    shapeTables(state.tokens);
    shapeBlocksAndMarks(state.tokens);
  });

  const escape = md.utils.escapeHtml;
  md.renderer.rules.table_open = (tokens, idx) => {
    const caption = (tokens[idx].meta as { caption?: string } | null)?.caption;
    // A focusable, named region, so keyboard users can scroll a table too wide for its box.
    return `<div role="region" tabindex="0" aria-label="${escape(caption || 'Table')}" class="${CLASS.tableWrap}" data-legal-table=""><table role="table" class="${CLASS.table}">${
      caption ? `<caption class="sr-only">${escape(caption)}</caption>` : ''
    }\n`;
  };
  md.renderer.rules.table_close = () => '</table></div>\n';
  // Code blocks: the words, escaped, in the site's block style; no language classes.
  const block = (content: string) =>
    `<pre class="${CLASS.pre}"><code>${escape(content)}</code></pre>\n`;
  md.renderer.rules.fence = (tokens, idx) => block(tokens[idx].content);
  md.renderer.rules.code_block = (tokens, idx) => block(tokens[idx].content);
  return md;
}

let instance: MarkdownIt | undefined;

/**
 * A legal text's Markdown as HTML: markdown-it escapes any HTML in it (`html: false`) and keeps
 * only safe links, so the result can be set as a page's HTML.
 */
export function renderLegalMarkdown(
  markdown: string,
  options: RenderOptions = {},
): string {
  instance ??= create();
  return instance.render(markdown, { ...options });
}

/** A text split on its `##` headings. */
export interface MarkdownSections {
  /** The Markdown before the first `##` heading; empty when there is none. */
  intro: string;
  /** Each `##` heading's plain words, and the Markdown under it. */
  sections: { heading: string; body: string }[];
}

/** Splits a text on its `##` headings, as the renderer reads them (never one inside a code block). */
export function markdownSections(markdown: string): MarkdownSections {
  instance ??= create();
  const lines = markdown.split('\n');
  const tokens = instance.parse(markdown, {});
  // The renderer moves a text's top headings to the page's level, so the level is read from the
  // mark itself: `##`, or a line of dashes under the words.
  const heads = tokens.flatMap((t, i) =>
    t.type === 'heading_open' &&
    t.level === 0 &&
    t.map &&
    (t.markup === '##' || t.markup === '-')
      ? [{ heading: plain(tokens[i + 1]).trim(), from: t.map[0], to: t.map[1] }]
      : [],
  );
  const between = (from: number, to?: number) =>
    lines.slice(from, to).join('\n').trim();
  return {
    intro: between(0, heads[0]?.from),
    sections: heads.map(({ heading, to }, i) => ({
      heading,
      body: between(to, heads[i + 1]?.from),
    })),
  };
}

/** One block of a legal text as plain words (lib/redline.ts compares these). */
export interface TextBlock {
  /** A heading (a section starts here). */
  heading: boolean;
  text: string;
}

/**
 * A legal text's Markdown as plain blocks, in order: each heading, paragraph, list item (with its
 * bullet or number) and table row (its cells joined), without marks, links' addresses or heading
 * anchors. What "what changed" compares, so a moved link or a bold word reads as words.
 */
export function legalTextBlocks(markdown: string): TextBlock[] {
  instance ??= create();
  const reader = new BlockReader();
  for (const t of instance.parse(markdown, {})) reader.read(t);
  return reader.blocks;
}

/** An inline token's words, without marks; line breaks as spaces. */
const words = (t: Token) =>
  (t.children ?? [])
    .map((c) =>
      c.type === 'text' || c.type === 'code_inline'
        ? c.content
        : c.type === 'softbreak' || c.type === 'hardbreak'
          ? ' '
          : '',
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

/** Reads a legal text's tokens, in order, into plain blocks. */
class BlockReader {
  readonly blocks: TextBlock[] = [];
  private heading = false;
  /** Open lists: the next item's number (null for bullets). */
  private readonly lists: (number | null)[] = [];
  /** The next text's bullet or number (a list item's first paragraph). */
  private bullet = '';
  /** The open table row's cells. */
  private row: string[] | null = null;

  read(t: Token) {
    switch (t.type) {
      case 'heading_open':
      case 'heading_close':
        this.heading = t.type === 'heading_open';
        break;
      case 'bullet_list_open':
      case 'ordered_list_open':
      case 'bullet_list_close':
      case 'ordered_list_close':
      case 'list_item_open':
        this.list(t);
        break;
      case 'tr_open':
      case 'tr_close':
        this.tableRow(t);
        break;
      case 'inline':
        this.text(words(t));
        break;
      case 'fence':
      case 'code_block':
        if (t.content.trim())
          this.blocks.push({ heading: false, text: t.content.trim() });
        break;
    }
  }

  private list(t: Token) {
    if (t.type === 'bullet_list_open') this.lists.push(null);
    else if (t.type === 'ordered_list_open')
      this.lists.push(Number(t.attrGet('start') ?? 1));
    else if (t.type === 'list_item_open') {
      const n = this.lists.at(-1);
      this.bullet = n == null ? '• ' : `${n}. `;
      if (n != null) this.lists[this.lists.length - 1] = n + 1;
    } else this.lists.pop();
  }

  private tableRow(t: Token) {
    if (t.type === 'tr_open') {
      this.row = [];
      return;
    }
    if (this.row?.some(Boolean))
      this.blocks.push({ heading: false, text: this.row.join(' · ') });
    this.row = null;
  }

  private text(text: string) {
    if (this.row) this.row.push(text);
    else if (text) {
      this.blocks.push({
        heading: this.heading,
        text: `${this.bullet}${text}`,
      });
      this.bullet = '';
    }
  }
}
