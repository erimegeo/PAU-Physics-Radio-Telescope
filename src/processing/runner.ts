/** Debounced runs where only the newest request counts. */

export type Outcome<O> = { ok: true; value: O } | { ok: false; error: unknown };

/**
 * Calls `run` with the newest submitted input after `delayMs` without a newer one. A result arriving
 * after a newer submit (or `cancel`) is dropped, so a slow old run never replaces a newer result.
 */
export class LatestRunner<I, O> {
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly run: (input: I) => Promise<O>,
    private readonly delayMs: number,
  ) {}

  submit(input: I, done: (outcome: Outcome<O>) => void): void {
    clearTimeout(this.timer);
    const seq = ++this.seq;
    this.timer = setTimeout(() => {
      this.run(input).then(
        (value) => seq === this.seq && done({ ok: true, value }),
        (error: unknown) => seq === this.seq && done({ ok: false, error }),
      );
    }, this.delayMs);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.seq += 1;
  }
}
