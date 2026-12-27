// Plain word matching between tickets, for the duplicate finder (similar.mjs). Each ticket becomes a
// weighted bag of words: rare words count more than common ones (TF-IDF), and title words count
// twice. Two tickets score the cosine of their bags, 0 (no word shared) to 1 (the same words).

// Words too common in tickets to say anything about one.
const STOP = new Set(
  `the and for are but not you all any can had her was one our out has have this that with from they
  will would there their what when which who how its into than then them these those been being were
  does did doing done should could also just only some such very more most other over under again
  about after before because while where here each both few own same too can't don't isn't it's
  i'm we're they're page need needs use used using get gets make made like want see seen shows show
  able way new now yet still per via etc`.split(/\s+/),
);

/** A word's stem: lower case, plural and common endings cut, so "uploads" matches "uploading". */
const stem = (w) =>
  w
    .replace(/'s$/, '')
    .replace(/(?:ing|ed|es|s)$/, (end, at) => (at >= 4 ? '' : end));

/** The words of a text that count: three letters or more, not a stop word, stemmed. */
export function words(text) {
  return (
    String(text ?? '')
      .toLowerCase()
      .match(/[a-z][a-z0-9']+/g) ?? []
  )
    .filter((w) => w.length >= 3 && !STOP.has(w))
    .map(stem)
    .filter((w) => w.length >= 3);
}

const counts = (list, into = new Map(), by = 1) => {
  for (const w of list) into.set(w, (into.get(w) ?? 0) + by);
  return into;
};

/** A ticket's words, title twice. */
export const ticketWords = ({ title, body }) =>
  counts(words(body), counts(words(title), new Map(), 2));

/**
 * Scores `query` (a Map from ticketWords, or words) against every ticket in `corpus`
 * ([{ number, title, body, state }]): [{ ticket, score }], best first.
 */
export function rank(query, corpus) {
  const bags = corpus.map((t) => ({ ticket: t, bag: ticketWords(t) }));
  const df = new Map();
  for (const { bag } of [...bags, { bag: query }])
    for (const w of bag.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const n = bags.length + 1;
  const weigh = (bag) => {
    const v = new Map();
    for (const [w, c] of bag) v.set(w, c * Math.log(1 + n / df.get(w)));
    return v;
  };
  const norm = (v) => Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0));
  const q = weigh(query);
  const qn = norm(q);
  return bags
    .map(({ ticket, bag }) => {
      const v = weigh(bag);
      let dot = 0;
      for (const [w, x] of q) dot += x * (v.get(w) ?? 0);
      const d = qn * norm(v);
      return { ticket, score: d ? dot / d : 0 };
    })
    .sort((a, b) => b.score - a.score || a.ticket.number - b.ticket.number);
}

// The score from which two tickets count as close. On the 189 tickets of December 2026, real repeats
// scored 0.45 to 0.65, and tickets on one subject that ask for different work mostly 0.35 to 0.45.
export const THRESHOLD = 0.45;
export const MAX_MATCHES = 5;

/** Up to five tickets in `corpus` close to `query`, best first. */
export const closest = (query, corpus) =>
  rank(query, corpus)
    .filter((m) => m.score >= THRESHOLD)
    .slice(0, MAX_MATCHES);
