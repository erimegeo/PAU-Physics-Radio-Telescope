import { describe, expect, it } from "vitest";
import type { FrequencyAxis } from "../lib/plot";
import type { RowBatch } from "./api";
import type { LiveRecording } from "./recorder";
import { appendRows, binRange, burstStarts, createRowStore, EMPTY_ROWS, rangePower, rowTarget, type LiveRows } from "./useLiveRows";

const BINS = 4;

/** Rows `from`..`from + count - 1`; row r has values r*10 + bin, band power r, burst where listed. */
function batch(from: number, count: number, bursts: number[] = []): RowBatch {
  const values = new Float32Array(count * BINS);
  for (let i = 0; i < count; i += 1) for (let b = 0; b < BINS; b += 1) values[i * BINS + b] = (from + i) * 10 + b;
  return {
    from,
    count,
    bins: BINS,
    values,
    bandPower: Float32Array.from({ length: count }, (_, i) => from + i),
    flagged: Uint16Array.from({ length: count }, (_, i) => (from + i) % 3),
    burst: Uint8Array.from({ length: count }, (_, i) => (bursts.includes(from + i) ? 1 : 0)),
  };
}

function rowValues(rows: LiveRows, r: number): number[] {
  return Array.from(rows.values.subarray(r * rows.bins, (r + 1) * rows.bins));
}

describe("appendRows", () => {
  it("grows by doubling and keeps every row in order", () => {
    let rows = appendRows(EMPTY_ROWS, batch(0, 50));
    expect(rows.count).toBe(50);
    expect(rows.bandPower.length).toBe(64);
    const firstValues = rows.values;
    rows = appendRows(rows, batch(50, 10));
    // Fits in the spare capacity: same array, more rows.
    expect(rows.values).toBe(firstValues);
    rows = appendRows(rows, batch(60, 10));
    expect(rows.bandPower.length).toBe(128);
    expect(rows.values).not.toBe(firstValues);
    expect(rows.count).toBe(70);
    for (const r of [0, 49, 50, 69]) {
      expect(rowValues(rows, r)).toEqual([r * 10, r * 10 + 1, r * 10 + 2, r * 10 + 3]);
      expect(rows.bandPower[r]).toBe(r);
      expect(rows.flagged[r]).toBe(r % 3);
    }
  });

  it("skips rows it already holds and refuses a gap", () => {
    const rows = appendRows(EMPTY_ROWS, batch(0, 5));
    const overlapping = appendRows(rows, batch(3, 4));
    expect(overlapping.count).toBe(7);
    expect(rowValues(overlapping, 6)).toEqual([60, 61, 62, 63]);
    expect(appendRows(rows, batch(0, 5))).toBe(rows);
    expect(() => appendRows(rows, batch(6, 2))).toThrow(/missing/);
  });

  it("does not change rows below the previous count when appending in place", () => {
    const before = appendRows(EMPTY_ROWS, batch(0, 3));
    const snapshot = Array.from(before.values.subarray(0, before.count * BINS));
    appendRows(before, batch(3, 2));
    expect(Array.from(before.values.subarray(0, before.count * BINS))).toEqual(snapshot);
  });
});

describe("createRowStore", () => {
  /** Fetch that resolves when `release` is called; records each `from` and the peak number in flight. */
  function controlledFetch(available: () => number) {
    const pending: (() => void)[] = [];
    const log = { froms: [] as number[], inFlight: 0, peak: 0 };
    const fetchRows = (from: number) =>
      new Promise<RowBatch | null>((resolve) => {
        log.froms.push(from);
        log.inFlight += 1;
        log.peak = Math.max(log.peak, log.inFlight);
        pending.push(() => {
          log.inFlight -= 1;
          const end = available();
          resolve(end > from ? batch(from, end - from) : batch(from, 0));
        });
      });
    const release = async () => {
      while (pending.length > 0) {
        pending.shift()?.();
        // Lets the store finish the pass and issue its next request, if any.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };
    return { fetchRows, release, log };
  }

  it("never has two requests in flight and asks only for new rows", async () => {
    let available = 3;
    const fake = controlledFetch(() => available);
    const store = createRowStore(fake.fetchRows);
    store.select("a");
    const first = store.pull();
    available = 5;
    void store.pull();
    void store.pull();
    expect(fake.log.froms).toEqual([0]);
    await fake.release();
    await first;
    expect(fake.log.peak).toBe(1);
    // One extra pass for the calls made during the first request, starting after the rows held.
    expect(fake.log.froms).toEqual([0, 5]);
    expect(store.get().rows.count).toBe(5);
  });

  it("starts empty for a new recording and drops a late batch of the previous one", async () => {
    let available = 4;
    const fake = controlledFetch(() => available);
    const store = createRowStore(fake.fetchRows);
    store.select("a");
    await Promise.all([store.pull(), fake.release()]);
    expect(store.get().rows.count).toBe(4);

    // Selecting the same id keeps the rows; a stopped recording stays visible.
    store.select("a");
    expect(store.get().rows.count).toBe(4);

    const late = store.pull();
    store.select("b");
    expect(store.get()).toMatchObject({ id: "b", rows: { count: 0 } });
    available = 9;
    await fake.release();
    await late;
    expect(store.get().rows.count).toBe(0);

    available = 2;
    await Promise.all([store.pull(), fake.release()]);
    expect(store.get()).toMatchObject({ id: "b", rows: { count: 2 }, error: null });
  });

  it("reaches the saved spectrum count with one more pull after the recording ends", async () => {
    let available = 5;
    const store = createRowStore(async (from) => batch(from, Math.max(0, available - from)));
    const running = { latest: { rows: 5 }, savedSpectra: null } as unknown as LiveRecording;
    store.select("a");
    if (rowTarget(running) > store.get().rows.count) await store.pull();
    expect(store.get().rows.count).toBe(5);

    // Stopped: three spectra were saved after the last update, and Rust still serves the rows.
    available = 8;
    const ended = { ...running, savedSpectra: 8 } as LiveRecording;
    expect(rowTarget(ended)).toBe(8);
    if (rowTarget(ended) > store.get().rows.count) await store.pull();
    expect(store.get().rows.count).toBe(8);
    expect(rowTarget(null)).toBe(0);
  });

  it("keeps the rows and reports the error when a request fails", async () => {
    const store = createRowStore(async (from) => (from === 0 ? batch(0, 2) : Promise.reject("Row batch length 3 does not match its header (16).")));
    store.select("a");
    await store.pull();
    await store.pull();
    expect(store.get().rows.count).toBe(2);
    expect(store.get().error).toBe("Row batch length 3 does not match its header (16).");
  });
});

describe("visible range power", () => {
  // 1024 channels in 4 bins of 256: bin k is centered on channel 256k + 127.5.
  const axis: FrequencyAxis = { centerFrequencyHz: 1_000_000, sampleRateHz: 1024, channels: 1024 };

  it("selects the bins whose centers are inside the window", () => {
    expect(binRange(axis, BINS, null)).toEqual([0, 3]);
    // Bin centers: 999 615.5, 999 871.5, 1 000 127.5, 1 000 383.5 Hz.
    expect(binRange(axis, BINS, [999_800, 1_000_200])).toEqual([1, 2]);
    expect(binRange(axis, BINS, [999_000, 1_001_000])).toEqual([0, 3]);
    // A window between two centers takes the nearest bin.
    expect(binRange(axis, BINS, [999_880, 999_890])).toEqual([1, 1]);
  });

  it("averages the bins of each row and continues where it stopped", () => {
    let rows = appendRows(EMPTY_ROWS, batch(0, 3));
    const whole = rangePower(rows, [0, 3], null);
    expect(Array.from(whole.values.subarray(0, 3))).toEqual([1.5, 11.5, 21.5]);

    const part = rangePower(rows, [1, 2], whole);
    expect(Array.from(part.values.subarray(0, 3))).toEqual([1.5, 11.5, 21.5]);
    const edge = rangePower(rows, [3, 3], part);
    expect(Array.from(edge.values.subarray(0, 3))).toEqual([3, 13, 23]);

    rows = appendRows(rows, batch(3, 2));
    const continued = rangePower(rows, [3, 3], edge);
    expect(continued.values).toBe(edge.values);
    expect(Array.from(continued.values.subarray(0, 5))).toEqual([3, 13, 23, 33, 43]);
    expect(Array.from(continued.values.subarray(0, 5))).toEqual(Array.from(rangePower(rows, [3, 3], null).values.subarray(0, 5)));
  });
});

describe("burstStarts", () => {
  it("marks the first row of each run of burst rows at row index × integration time", () => {
    const rows = appendRows(EMPTY_ROWS, batch(0, 12, [0, 1, 5, 7, 8, 9, 11]));
    expect(burstStarts(rows, 0.5)).toEqual([0, 2.5, 3.5, 5.5]);
    expect(burstStarts(EMPTY_ROWS, 1)).toEqual([]);
  });
});
