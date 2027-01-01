/**
 * The AI check's models: the name a configuration stores (`ratingConfig.model`), and the exact
 * release it stands for at OpenRouter. The job asks for that release and refuses an answer from any
 * other, so every rating of a configuration comes from one release.
 */
const RELEASES: ReadonlyMap<string, string> = new Map([
  ['jev-1.16.0', 'typesafe/jev-1.16-20261216'],
]);

/** The model a configuration saved now is given. */
export const CURRENT_RATING_MODEL = 'jev-1.16.0';

/** OpenRouter's id of `model`'s release, or undefined for a name we don't know. */
export const openRouterRelease = (model: string): string | undefined =>
  RELEASES.get(model);
