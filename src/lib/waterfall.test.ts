import { describe, expect, it } from "vitest";
import { COLORMAP, binRowCounts, columnSpan, paintWaterfall, percentileRange, timeBin } from "./waterfall";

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

describe("COLORMAP", () => {
  it("is viridis: dark purple to yellow", () => {
    expect(COLORMAP.length).toBe(768);
    expect(Array.from(COLORMAP.slice(0, 3))).toEqual([68, 1, 84]);
    expect(Array.from(COLORMAP.slice(765, 768))).toEqual([253, 231, 37]);
  });
});

describe("columnSpan", () => {
  it("maps a frequency window to a bin range", () => {
    const axis = { centerFrequencyHz: 100, sampleRateHz: 10, channels: 10 };
    expect(columnSpan(axis, 10, null)).toEqual([0, 10]);
    expect(columnSpan(axis, 10, [100, 104])).toEqual([5, 10]);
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
