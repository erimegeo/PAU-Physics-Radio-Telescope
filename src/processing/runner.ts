/** Debounced runs, one at a time, where only the newest request counts. */

export type Outcome<O> = { ok: true; value: O } | { ok: false; error: unknown };

type Pending<I, O> = { input: I; done: (outcome: Outcome<O>) => void; seq: number };

/**
 * Calls `run` with the newest submitted input after `delayMs` without a newer one. At most one run is
 * in flight: an input due while one runs waits, replacing any older waiting input, and starts when the
 * run returns. A result arriving after a newer submit (or `cancel`) is dropped, so a slow old run never
 * replaces a newer result.
 */
export class LatestRunner<I, O> {
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private pending: Pending<I, O> | null = null;

  constructor(
    private readonly run: (input: I) => Promise<O>,
    private readonly delayMs: number,
  ) {}

  submit(input: I, done: (outcome: Outcome<O>) => void): void {
    clearTimeout(this.timer);
    this.pending = null;
    const seq = ++this.seq;
    this.timer = setTimeout(() => {
      this.pending = { input, done, seq };
      this.next();
    }, this.delayMs);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.pending = null;
    this.seq += 1;
  }

  private next(): void {
    if (this.busy || !this.pending) return;
    const { input, done, seq } = this.pending;
    this.pending = null;
    this.busy = true;
    const finish = (outcome: Outcome<O>) => {
      this.busy = false;
      try {
        if (seq === this.seq) done(outcome);
      } catch (error) {
        // A failing callback is reported but must not stop the runs after it.
        console.error(error);
      } finally {
        this.next();
      }
    };
    // Started inside `then`, so a synchronous throw from `run` becomes a failed outcome.
    Promise.resolve()
      .then(() => this.run(input))
      .then(
        (value) => finish({ ok: true, value }),
        (error: unknown) => finish({ ok: false, error }),
      );
  }
}
