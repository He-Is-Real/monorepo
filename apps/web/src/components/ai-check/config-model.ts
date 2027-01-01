import type { RatingConfig } from './admin-api';

/** api-admin's limit. */
export const MAX_AREAS = 20;
/** Longer titles don't fit the map or the rating bars. */
export const TITLE_MAX = 60;

/** An area on the page. `id` is the page's own; `key` is the API's, missing on a new area. */
export interface FormArea {
  id: string;
  key?: string;
  title: string;
  guidance: string;
}

/** The configuration as it stands on the page. */
export interface Form {
  systemPrompt: string;
  areas: FormArea[];
  principlesVersion: number;
}

export const formOf = (config: RatingConfig): Form => ({
  systemPrompt: config.systemPrompt,
  principlesVersion: config.principlesVersion,
  areas: config.areas.map((a) => ({
    id: a.key,
    key: a.key,
    title: a.title,
    guidance: a.guidance,
  })),
});

/** What `SaveRatingConfig` takes, but the version. */
export const toSave = (form: Form) => ({
  systemPrompt: form.systemPrompt,
  areas: form.areas.map(({ key, title, guidance }) => ({
    ...(key === undefined ? {} : { key }),
    title: title.trim(),
    guidance,
  })),
  principlesVersion: form.principlesVersion,
});

/** The words the AI is given, to tell whether two configurations are the same. */
export const wordsOf = (form: Form): string => JSON.stringify(toSave(form));

/**
 * Each difference from `saved` as the save bar lists it, in the page's order. `field` is its own for
 * each: an area's key comes from its title, so `area-` keeps one called "Prompt" apart from the prompt.
 */
export function changesBetween(
  saved: Form,
  form: Form,
): { field: string; text: string }[] {
  const changes: { field: string; text: string }[] = [];
  const add = (field: string, text: string) => changes.push({ field, text });
  if (saved.principlesVersion !== form.principlesVersion)
    add(
      'principles',
      `Sharing Principles: version ${saved.principlesVersion} → version ${form.principlesVersion}`,
    );
  if (saved.systemPrompt !== form.systemPrompt)
    add('prompt', 'System prompt: changed');
  const before = new Map(saved.areas.map((a) => [a.id, a]));
  const after = new Set(form.areas.map((a) => a.id));
  form.areas.forEach((area, i) => {
    const was = before.get(area.id);
    const name = `Area ${i + 1} “${area.title}”`;
    if (!was) {
      add(`area-${area.id}`, `${name}: added`);
      return;
    }
    const what = [
      was.title !== area.title && `renamed from “${was.title}”`,
      was.guidance !== area.guidance && 'guidance changed',
    ].filter(Boolean);
    if (what.length) add(`area-${area.id}`, `${name}: ${what.join(', ')}`);
  });
  for (const area of saved.areas)
    if (!after.has(area.id))
      add(`removed-${area.id}`, `Area “${area.title}”: removed`);
  const order = (areas: FormArea[], kept: (id: string) => boolean) =>
    areas.flatMap((a) => (kept(a.id) ? [a.id] : [])).join('\n');
  if (
    order(saved.areas, (id) => after.has(id)) !==
    order(form.areas, (id) => before.has(id))
  )
    add('order', 'Areas: in a new order');
  return changes;
}

/** What must be put right before it can be saved or tried, by the field it is about. */
export interface FormErrors {
  prompt?: string;
  areas?: string;
  /** By the area's `id`. */
  titles: Record<string, string>;
}

/** The form's faults, as api-admin would refuse them; null when there are none. */
export function checkForm(form: Form): FormErrors | null {
  const errors: FormErrors = { titles: {} };
  if (!form.systemPrompt.trim()) errors.prompt = 'Write the system prompt.';
  if (form.areas.length === 0) errors.areas = 'Add at least one area.';
  const seen = new Set<string>();
  for (const { id, title } of form.areas) {
    const name = title.trim().toLowerCase();
    if (seen.has(name))
      errors.titles[id] = 'Another area has this title. Rename one of them.';
    seen.add(name);
  }
  return errors.prompt || errors.areas || Object.keys(errors.titles).length
    ? errors
    : null;
}

/** `areas` with the one at `from` moved to `to`. */
export function moved(areas: FormArea[], from: number, to: number): FormArea[] {
  const next = [...areas];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

const ID = /^[0-9A-Za-z_-]{1,64}$/;

/** The story a pasted link or id names, or null when the words are a title. */
export function storyIn(text: string): {
  id: string;
  /** A link, or too long and mixed to be a word. */ sure: boolean;
} | null {
  const t = text.trim();
  const link = /\/moderation\/([0-9A-Za-z_-]{1,64})(?:[/?#]|$)/.exec(t);
  if (link) return { id: link[1], sure: true };
  return ID.test(t) ? { id: t, sure: t.length >= 16 && /\d/.test(t) } : null;
}
