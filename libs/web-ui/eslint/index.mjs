// The web library's lint checks (Joel, 20 November 2026), for any website that uses
// @heisreal/web-ui. In its eslint.config.mjs:
//
//   import webUi from '@heisreal/web-ui/eslint';
//   export default [...yourConfig, ...webUi.configs.pages];
//
// - `field-look` (Joel, 2026-11-19): text boxes and text areas are the library's `Input`
//   and `Textarea`; a class string with the field look (the input border and background and a
//   focus ring) in a page is a hand-made copy.
// - `no-raw-colour` (Joel, 20 November 2026): every colour is the theme's, by meaning
//   (`danger`, `warning`, `brand`… in styles/theme.css). A hex colour, an rgb()/hsl()/oklch()
//   colour, or a Tailwind palette class (`red-600`, `bg-white`, `text-amber-500`) in a page fails.
//   A colour a third party sets (a brand logo) is allowed with an eslint-disable comment that
//   says so.
// - `no-text-look` (Joel, 21 November 2026): text looks are the library's `Heading`,
//   `Text`, `Quote` and `TextLink`. A text colour, size, weight, line height, letter spacing,
//   capitals or italics class in a page fails. Only strings that read as class lists count (every
//   word class-like), so ordinary words in sentences never do. A page that truly needs its own
//   look (the styling order's last step) wraps it in an eslint-disable comment that says why.
// - `no-emoji-icon` (Joel, 9 December 2026, REQ-LOOK-050): icons are the library's `Icon`.
//   An emoji (Unicode's Extended_Pictographic, except (c), (R) and TM) or a symbol that is only
//   ever an icon (ticks, crosses, stars, hearts, circular arrows, small triangles) in a string or
//   JSX text fails. Arrows, minus and times signs pass: in a sentence they are typography
//   ("15 → 20").
// They read every string and template literal, so class names built in constants count too.

/** Whole class names only, in any order: one look-ahead each. */
const has = (name, whole = true) =>
  `(?=.*(?:^|\\s)${name}${whole ? '(?:\\s|$)' : ''})`;
const FIELD_LOOK = new RegExp(
  [
    has('border-input'),
    has('bg-input-background'),
    has('focus-visible:ring', false),
  ].join(''),
);

const PALETTE = [
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'emerald',
  'teal',
  'cyan',
  'sky',
  'blue',
  'indigo',
  'violet',
  'purple',
  'fuchsia',
  'pink',
  'rose',
  'slate',
  'gray',
  'zinc',
  'neutral',
  'stone',
  'taupe',
  'mauve',
  'mist',
  'olive',
  'white',
  'black',
].join('|');
const UTILITY = [
  'bg',
  'text',
  'border(?:-[xytrblse])?',
  'outline',
  'ring',
  'ring-offset',
  'inset-ring',
  'fill',
  'stroke',
  'from',
  'via',
  'to',
  'divide',
  'decoration',
  'shadow',
  'inset-shadow',
  'drop-shadow',
  'text-shadow',
  'accent',
  'caret',
  'placeholder',
].join('|');
/** One class (after its variants, e.g. `dark:hover:`) that names a Tailwind palette colour. */
const PALETTE_CLASS = new RegExp(
  `(?:^|:)!?(?:${UTILITY})-(?:${PALETTE})(?:-\\d{2,3})?(?:\\/[\\w.\\[\\]-]+)?!?$`,
);
// Not inside a word or a path; `_` is Tailwind's space in arbitrary values (`[0_1px_#000]`).
const HEX =
  /(?<![a-z0-9&#/.-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![a-z0-9-])/i;
const COLOUR_FUNCTION =
  /(?<![a-z0-9-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;
/** CSS's named colours (CSS Color 4), as whole words. */
const CSS_NAMED = [
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen',
].join('|');
/** A named colour as a whole word (not part of a longer word or a `--variable`). */
const NAMED_WORD = new RegExp(
  `(?<![a-z0-9-])(?:${CSS_NAMED})(?![a-z0-9-])`,
  'i',
);
/**
 * A Tailwind colour utility with an arbitrary value (`text-[red]`, `bg-[color:navy]`), or an
 * arbitrary colour property (`[color:red]`, `[--logo:white]`): group 1 is the value. Not
 * `content-['Red']` (text), not a selector variant (`[&_.red]:block`).
 */
const ARBITRARY_COLOUR_VALUE = new RegExp(
  `(?:^|:)!?(?:(?:${UTILITY})-\\[([^\\]]*)\\]|\\[(?:--[\\w-]+|color|background(?:-color)?|border(?:-[a-z]+)*-color|outline-color|fill|stroke|caret-color|accent-color|text-decoration-color):([^\\]]*)\\])!?$`,
  'i',
);
/** A url(…) and quoted text aren't colours: `bg-[url('/images/red.webp')]`, `fill="url(#red)"`. */
const withoutUrls = (text) => text.replace(/url\([^)]*\)/gi, 'url()');
const withoutQuoted = (text) =>
  withoutUrls(text).replace(/'[^']*'|"[^"]*"/g, "''");

/**
 * Attributes and keys whose value is a link, a fragment or a name, never a colour: `#add` there
 * is a link to an id, not a hex colour.
 */
const NOT_A_COLOUR_KEY =
  /^(?:href|to|src|srcSet|action|formAction|id|htmlFor|for|name|key|target|rel|hash|url|pathname|path|as|aria-[\w-]+|data-[\w-]+)$/i;
/**
 * Attributes and style keys that take a colour: in these, a plain colour word (`red`) is a raw
 * colour too. `color`, `backgroundColor`, `borderTopColor`, `background`, `border`, `fill`,
 * `stopColor`, `boxShadow`… (not `borderRadius` or `borderWidth`).
 */
const COLOUR_KEY =
  /colou?r$|^(?:background|backgroundImage|border(?:Top|Right|Bottom|Left|(?:Block|Inline)(?:Start|End)?)?|outline|fill|stroke|boxShadow|textShadow|textDecoration|columnRule|mask|filter)$/i;

/**
 * Why a string holds a raw colour, or null. `key` is its attribute or property name, if any.
 * Named colours (`red`) count only where a colour goes: a colour attribute or style key, or a
 * Tailwind arbitrary colour value; never in ordinary text, quoted text or a url(…).
 */
export function rawColour(text, key) {
  const urlLike = key !== undefined && NOT_A_COLOUR_KEY.test(key);
  if (!urlLike && HEX.test(withoutUrls(text))) return 'a hex colour';
  if (COLOUR_FUNCTION.test(text)) return 'a colour function';
  if (
    key !== undefined &&
    COLOUR_KEY.test(key) &&
    NAMED_WORD.test(withoutQuoted(text))
  )
    return 'a named colour';
  for (const word of text.split(/\s+/)) {
    if (PALETTE_CLASS.test(word)) return `the palette class \`${word}\``;
    const arbitrary = ARBITRARY_COLOUR_VALUE.exec(word);
    if (
      arbitrary &&
      NAMED_WORD.test(withoutQuoted(arbitrary[1] ?? arbitrary[2]))
    )
      return `a named colour in \`${word}\``;
  }
  return null;
}

/** `text-*` utilities that place or wrap text rather than style it: layout, allowed. */
const TEXT_LAYOUT =
  /^text-(?:left|right|center|justify|start|end|balance|pretty|wrap|nowrap|ellipsis|clip)$/;
/**
 * A text look, after its variants (`sm:`, `hover:`, `group-open:`) and `!`: a text, font, leading
 * or tracking utility (negative tracking and leading too), capitals or italics, or an arbitrary
 * property that sets one (`[font-size:40px]`, `[color:var(--danger)]`).
 */
const TEXT_LOOK =
  /^(?:text-.+|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|mono|serif|sans|\[.+\]|\(.+\))|-?leading-.+|-?tracking-.+|uppercase|lowercase|capitalize|normal-case|italic|not-italic|\[(?:color|font|font-size|font-weight|font-style|font-family|line-height|letter-spacing|text-transform)\s*:.+\])$/;
/** One word as a Tailwind class could be written: no capitals, no sentence punctuation. */
const CLASS_LIKE = /^[a-z0-9!@:\-[\]()/&_.%,#'*>=+~]+$/;

/**
 * Whether a word could be a class, judged without what's inside its brackets and its group or
 * peer name: `[&[data-state="open"]]:block` and `group-hover/Story:underline` are classes.
 */
function classLike(word) {
  let w = word.replace(/\/[A-Za-z][\w-]*/g, '/x');
  for (let before = ''; before !== w;) {
    before = w;
    w = w.replace(/\[[^[\]]*\]|\([^()]*\)/g, 'x');
  }
  return CLASS_LIKE.test(w);
}

/**
 * The first text-look class in a class list, or null. With `classes` (a class attribute, a
 * `className` key or a class helper's argument) every word is checked on its own; otherwise the
 * text must look like a class list throughout, so a sentence that names a look isn't one.
 */
export function textLook(text, classes = false) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || (!classes && !words.every(classLike))) return null;
  for (const word of words) {
    // Variants end at the last `:` outside brackets: `sm:text-lg`, `[&_p]:italic`.
    let depth = 0;
    let cut = 0;
    for (let i = 0; i < word.length; i++) {
      const c = word[i];
      if (c === '[' || c === '(') depth++;
      else if (c === ']' || c === ')') depth--;
      else if (c === ':' && depth === 0) cut = i + 1;
    }
    const base = word.slice(cut).replace(/^!|!$/g, '');
    if (TEXT_LAYOUT.test(base)) continue;
    if (TEXT_LOOK.test(base)) return word;
  }
  return null;
}

/** Functions whose string arguments are class lists. */
const CLASS_HELPER = /^(?:cn|cva|cx|clsx|classNames|twMerge|twJoin|tv)$/;
/** Attribute and object keys whose value is a class list. */
const CLASS_KEY = /^(?:className|class)$/;

/** Expressions a class list passes through on its way to the attribute, key or helper call. */
const PASS_THROUGH = new Set([
  'ConditionalExpression',
  'LogicalExpression',
  'ArrayExpression',
  'TemplateLiteral',
  'JSXExpressionContainer',
]);

/**
 * Whether a string is (part of) a class list: a `className` attribute or key, or an argument of
 * a class helper, through conditionals, `&&`, arrays and template literals.
 */
function inClasses(node) {
  const key = keyOf(node);
  if (key !== undefined) return CLASS_KEY.test(key);
  let n = node.type === 'TemplateElement' ? node.parent : node;
  while (n.parent && PASS_THROUGH.has(n.parent.type)) {
    // A conditional's test is a condition, not one of its classes.
    if (n.parent.type === 'ConditionalExpression' && n.parent.test === n)
      return false;
    n = n.parent;
  }
  return n.parent ? takesClasses(n.parent, n) : false;
}

/** Whether `p` takes its child `n` as a class list: a class attribute, a class key or a class helper's argument. */
function takesClasses(p, n) {
  if (p.type === 'JSXAttribute')
    return p.name.type === 'JSXIdentifier' && CLASS_KEY.test(p.name.name);
  if (p.type === 'Property' && p.value === n && !p.computed)
    return (
      (p.key.type === 'Identifier' && CLASS_KEY.test(p.key.name)) ||
      (p.key.type === 'Literal' && CLASS_KEY.test(String(p.key.value)))
    );
  if (p.type === 'CallExpression' && p.arguments.includes(n)) {
    const callee = p.callee;
    return callee.type === 'Identifier' && CLASS_HELPER.test(callee.name);
  }
  return false;
}

/** The attribute or object key a string is the value of (`href="…"`, `{ color: '…' }`). */
function keyOf(node) {
  let n = node.type === 'TemplateElement' ? node.parent : node;
  if (n.parent?.type === 'JSXExpressionContainer') n = n.parent;
  const p = n.parent;
  if (p?.type === 'JSXAttribute') {
    const name = p.name;
    return name.type === 'JSXNamespacedName'
      ? `${name.namespace.name}:${name.name.name}`
      : name.name;
  }
  if (p?.type === 'Property' && p.value === n && !p.computed) {
    if (p.key.type === 'Identifier') return p.key.name;
    if (p.key.type === 'Literal') return String(p.key.value);
  }
  return undefined;
}

/**
 * An emoji or a symbol that only ever stands in for an icon. © ® ™ are typography; arrows,
 * − and × are left to review, as they also sit in sentences ("15 → 20", "160 × 90"). Flags
 * (regional-indicator letters, 🇬🇧) and keycaps (a digit, # or * then the keycap mark, 1️⃣)
 * are emoji built from characters that are not Extended_Pictographic, so they are named here.
 */
const ICON_SYMBOL =
  /\p{Regional_Indicator}{1,2}|[0-9#*]\ufe0f?\u20e3|(?![\u00a9\u00ae\u2122])\p{Extended_Pictographic}|[\u2713\u2717\u2715\u2605\u2606\u2661\u21ba\u21bb\u25b4\u25b8\u25be\u25c2\u22ee]/u;

/** Calls `check(text, node)` for every string and template literal part. */
const strings = (check) => ({
  Literal(node) {
    if (typeof node.value === 'string') check(node.value, node);
  },
  TemplateElement(node) {
    check(node.value.raw, node);
  },
});

const plugin = {
  meta: { name: '@heisreal/web-ui' },
  rules: {
    'no-emoji-icon': {
      meta: {
        type: 'problem',
        docs: {
          description:
            "Icons are the line icons of @heisreal/web-ui's Icon, never an emoji or a text symbol.",
        },
        schema: [],
        messages: {
          symbol:
            'Use Icon from @heisreal/web-ui (libs/web-ui/src/icon.tsx; add a line icon there if none fits) instead of `{{symbol}}`: no emoji or text symbol stands in for an icon (REQ-LOOK-050).',
        },
      },
      create: (context) => {
        const check = (text, node) => {
          const hit = ICON_SYMBOL.exec(text);
          if (hit)
            context.report({
              node,
              messageId: 'symbol',
              data: { symbol: hit[0] },
            });
        };
        return {
          ...strings(check),
          JSXText: (node) => check(node.value, node),
        };
      },
    },
    'field-look': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Text boxes and text areas are Input and Textarea from @heisreal/web-ui.',
        },
        schema: [],
        messages: {
          copy: 'Use Input or Textarea from @heisreal/web-ui instead of copying the field look.',
        },
      },
      create: (context) =>
        strings((text, node) => {
          if (FIELD_LOOK.test(text))
            context.report({ node, messageId: 'copy' });
        }),
    },
    'no-text-look': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Text looks are Heading, Text, Quote and TextLink from @heisreal/web-ui.',
        },
        schema: [],
        messages: {
          look: 'Use Heading, Text, Quote or TextLink from @heisreal/web-ui instead of the text look `{{word}}` (libs/web-ui/README.md, "Styling order").',
        },
      },
      create: (context) =>
        strings((text, node) => {
          if (
            node.parent?.type === 'ImportDeclaration' ||
            node.parent?.type === 'ImportExpression' ||
            node.parent?.type === 'ExportNamedDeclaration' ||
            node.parent?.type === 'ExportAllDeclaration'
          )
            return;
          const key = keyOf(node);
          if (key !== undefined && NOT_A_COLOUR_KEY.test(key)) return;
          const word = textLook(text, inClasses(node));
          if (word) context.report({ node, messageId: 'look', data: { word } });
        }),
    },
    'no-raw-colour': {
      meta: {
        type: 'problem',
        docs: {
          description:
            "Colours are the theme's meaning names (@heisreal/web-ui theme.css).",
        },
        schema: [],
        messages: {
          raw: "Use the theme's colour names (danger, warning, success, info, brand, media…; libs/web-ui/README.md) instead of {{what}}.",
        },
      },
      create: (context) =>
        strings((text, node) => {
          // Import paths aren't colours (`logo-white.webp`).
          if (
            node.parent?.type === 'ImportDeclaration' ||
            node.parent?.type === 'ImportExpression'
          )
            return;
          const what = rawColour(text, keyOf(node));
          if (what) context.report({ node, messageId: 'raw', data: { what } });
        }),
    },
  },
};

/** Code that never ships to a browser page: tests and their fixtures. */
const NOT_PAGES = [
  '**/*.spec.ts',
  '**/*.spec.tsx',
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.test.mjs',
  'e2e/**',
  '**/eslint.config.mjs',
];

plugin.configs = {
  /** A website's pages: every check. */
  pages: [
    {
      files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs'],
      ignores: NOT_PAGES,
      plugins: { '@heisreal/web-ui': plugin },
      rules: {
        '@heisreal/web-ui/no-emoji-icon': 'error',
        '@heisreal/web-ui/field-look': 'error',
        '@heisreal/web-ui/no-raw-colour': 'error',
        '@heisreal/web-ui/no-text-look': 'error',
      },
    },
  ],
  /** The library itself: colours and icons (it defines the field and text looks). */
  library: [
    {
      files: ['**/*.ts', '**/*.tsx'],
      ignores: NOT_PAGES,
      plugins: { '@heisreal/web-ui': plugin },
      rules: {
        '@heisreal/web-ui/no-raw-colour': 'error',
        '@heisreal/web-ui/no-emoji-icon': 'error',
      },
    },
  ],
};

export default plugin;
