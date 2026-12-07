import { describe, expect, it } from "vitest";
import { COLORMAP, binRowCounts, columnSpan, paintWaterfall, percentileRange, timeBin, visibleRange } from "./waterfall";

describe("timeBin", () => {
  it("averages 5 rows into 2 without skipping any", () => {
    // rows of 2 bins: row i = [i, 10 i]
    const values = Float32Array.from([0, 0, 1, 10, 2, 20, 3, 30, 4, 40]);
    const out = timeBin(values, 5, 2, 2);
    // rows [0,2) and [2,5)
    expect(Array.from(out)).toEqual([0.5, 5, 3, 30]);
  });

  it("returns the rows unchanged when there are fewer than the target", () => {
    const values = Float32Array.from([1, 2, 3, 4]);
    expect(Array.from(timeBin(values, 2, 2, 5))).toEqual([1, 2, 3, 4]);
  });

  it("keeps a single high row visible in the average of its group", () => {
    const values = new Float32Array(100);
    values[50] = 100;
    const out = timeBin(values, 100, 1, 10);
    expect(Math.max(...out)).toBe(10);
  });
});

describe("binRowCounts", () => {
  it("marks a pixel row when any source row is set (any) or averages (mean)", () => {
    const counts = Uint8Array.from([0, 0, 0, 1, 0]);
    expect(Array.from(binRowCounts(counts, 2, "any"))).toEqual([0, 1]);
    const mean = binRowCounts(Uint16Array.from([0, 2, 4, 4, 0]), 2, "mean");
    expect(mean[0]).toBe(1);
    expect(mean[1]).toBeCloseTo(8 / 3, 5);
  });
  it("passes through when rows are fewer than the target", () => {
    expect(Array.from(binRowCounts(Uint8Array.from([1, 0]), 5, "any"))).toEqual([1, 0]);
  });
});

describe("percentileRange", () => {
  it("returns the 2nd and 98th percentile by default and ignores non-finite values", () => {
    const values = Array.from({ length: 101 }, (_, i) => i);
    values.push(Number.NaN);
    expect(percentileRange(values)).toEqual([2, 98]);
  });
  it("handles empty and constant input", () => {
    expect(percentileRange([])).toEqual([0, 1]);
    expect(percentileRange([3, 3, 3])).toEqual([3, 4]);
  });
});

describe("visibleRange", () => {
  // 2 rows of 8 bins: a bright band edge (bins 0 and 7) around faint structure in bins 2 to 5.
  const binned = Float32Array.from([100, 9, 1, 2, 3, 4, 9, 100, 100, 9, 5, 6, 7, 8, 9, 100]);

  it("takes the percentiles of the bins in view only", () => {
    expect(visibleRange(binned, 8, 2, [2, 6])).toEqual([1, 8]);
    expect(visibleRange(binned, 8, 2, [2.5, 5.5])).toEqual([1, 8]);
    expect(visibleRange(binned, 8, 2, [0, 8])).toEqual([1, 100]);
  });

  it("clamps a span reaching past the band and ignores rows beyond `rows`", () => {
    expect(visibleRange(binned, 8, 2, [-0.5, 8.5])).toEqual([1, 100]);
    expect(visibleRange(binned, 8, 1, [2, 6])).toEqual([1, 4]);
    expect(visibleRange(binned, 8, 0, [2, 6])).toEqual([0, 1]);
  });
});

describe("COLORMAP", () => {
  it("is viridis: dark purple to yellow", () => {
    expect(COLORMAP.length).toBe(768);
    expect(Array.from(COLORMAP.slice(0, 3))).toEqual([68, 1, 84]);
    expect(Array.from(COLORMAP.slice(765, 768))).toEqual([253, 231, 37]);
  });
});

describe("columnSpan", () => {
  const axis = { centerFrequencyHz: 100, sampleRateHz: 10, channels: 10 };
  // bin k is centred on binFrequencyHz = 95 + k and spans [k, k + 1] in bin coordinates
  it("is fractional and uses bin-centre conventions", () => {
    expect(columnSpan(axis, 10, null)).toEqual([0.5, 10.5]);
    expect(columnSpan(axis, 10, [100, 104.5])).toEqual([5.5, 10]);
  });
});

describe("waterfall and spectrum share one frequency mapping", () => {
  const axis = { centerFrequencyHz: 1000, sampleRateHz: 100, channels: 100 };
  const W = 50;
  const paintSpike = (k: number, window: [number, number] | null) => {
    const binned = new Float32Array(100);
    binned[k] = 1;
    const rgba = new Uint8ClampedArray(W * 4);
    paintWaterfall(rgba, W, 1, binned, 100, 1, columnSpan(axis, 100, window), 0, 1);
    const lit: number[] = [];
    for (let px = 0; px < W; px += 1) if (rgba[px * 4] !== COLORMAP[0]) lit.push(px);
    return lit;
  };
  const low = 1000 - 50;

  it("full band: first and last bins land in the first and last columns", () => {
    expect(paintSpike(0, null)).toContain(0);
    expect(paintSpike(99, null)).toContain(W - 1);
    expect(paintSpike(0, null)).not.toContain(W - 1);
  });

  it("a bin centred at f lands in the column whose interval contains f (full band and zoomed, mid-bin edges)", () => {
    for (const window of [null, [1003.3, 1021.7], [951.25, 990.5]] as ([number, number] | null)[]) {
      const [lo, hi] = window ?? [low, low + 100];
      for (const k of [3, 10, 40, 55, 70]) {
        const f = low + k; // binFrequencyHz(axis, 100, k)
        if (f < lo || f > hi) continue;
        const column = Math.min(W - 1, Math.floor(((f - lo) / (hi - lo)) * W));
        expect(paintSpike(k, window), `k=${k} window=${window}`).toContain(column);
      }
    }
  });
});

describe("paintWaterfall", () => {
  it("takes the maximum over the bins of a pixel column so a narrow line survives", () => {
    const binned = Float32Array.from([0, 0, 0, 9, 0, 0, 0, 0]); // 1 row, 8 bins
    const rgba = new Uint8ClampedArray(2 * 1 * 4);
    paintWaterfall(rgba, 2, 1, binned, 8, 1, [0, 8], 0, 9);
    expect(Array.from(rgba.slice(0, 3))).toEqual(Array.from(COLORMAP.slice(765, 768)));
    expect(Array.from(rgba.slice(4, 7))).toEqual(Array.from(COLORMAP.slice(0, 3)));
    expect(rgba[3]).toBe(255);
  });
});
