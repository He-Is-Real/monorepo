/**
 * Counts the steps a cleaning takes and stops it past `max`, so its cost has a limit that no text
 * can get around, on any machine. Everything that reads the text spends here for what it reads.
 */
export class Work {
  spent = 0;
  constructor(readonly max: number) {}

  spend(steps: number): void {
    this.spent += steps;
    if (this.spent > this.max) throw new Error('This text takes too long');
  }
}
