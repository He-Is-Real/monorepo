import { REMOVED, type Work } from '@heisreal/secrets';

/** A set of ASCII characters, written as in a regular expression's brackets. */
export type Chars = readonly boolean[];
export const chars = (set: string): Chars => {
  const one = new RegExp(`[${set}]`);
  return Array.from({ length: 128 }, (_, code) =>
    one.test(String.fromCharCode(code)),
  );
};

/**
 * Reads a text for the cleaning passes and builds it again without what they take out. Each
 * character read is counted ({@link Work}), and passes only move on, so none can rescan.
 */
export class TextReader {
  private out = '';
  private kept = 0;
  constructor(
    readonly text: string,
    private readonly work: Work,
  ) {}

  get length(): number {
    return this.text.length;
  }

  is(at: number, set: Chars): boolean {
    this.work.spend(1);
    return set[this.text.charCodeAt(at)] === true;
  }

  /** The first place from `at` whose character isn't in `set`. */
  skip(at: number, set: Chars): number {
    while (at < this.length && this.is(at, set)) at++;
    return at;
  }

  /** The first place from `at`, or `end`, whose character is in `set`. */
  until(at: number, set: Chars, end = this.length): number {
    while (at < end && !this.is(at, set)) at++;
    return at;
  }

  /** The text between two places. */
  slice(from: number, to: number): string {
    this.work.spend(to - from);
    return this.text.slice(from, to);
  }

  /** Takes out what stands between two places. Calls go from left to right. */
  remove(from: number, to: number): void {
    this.replace(from, to, REMOVED);
  }

  replace(from: number, to: number, by: string): void {
    this.out += this.text.slice(this.kept, from) + by;
    this.kept = to;
  }

  /** The text without what was taken out. */
  result(): string {
    return this.out + this.text.slice(this.kept);
  }
}
