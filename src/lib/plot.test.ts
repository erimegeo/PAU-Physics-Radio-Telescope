import { describe, expect, it } from "vitest";
import { binFrequencyHz, clampWindow, decimateMinMax, linePath, niceTicks, paddedRange, valuesInBand, zoomAbout } from "./plot";

describe("niceTicks", () => {
  it("picks round steps on multiples of 1, 2 and 5", () => {
    expect(niceTicks(1419.2, 1421.6, 6)).toEqual([1419.5, 1420, 1420.5, 1421, 1421.5]);
    expect(niceTicks(0, 1, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(131, 189, 4)).toEqual([140, 160, 180]);
    expect(niceTicks(-3, 7, 5)).toEqual([-2, 0, 2, 4, 6]);
  });

  it("leaves no floating-point residue", () => {
    for (const tick of niceTicks(0, 0.7, 7)) expect(String(tick).length).toBeLessThanOrEqual(3);
  });

  it("handles reversed, single-valued and non-finite ranges", () => {
    expect(niceTicks(7, -3, 5)).toEqual([-2, 0, 2, 4, 6]);
    expect(niceTicks(5, 5, 4)).toEqual([5]);
    expect(niceTicks(Number.NaN, 1, 4)).toEqual([]);
    expect(niceTicks(0, Number.POSITIVE_INFINITY, 4)).toEqual([]);
  });
});

describe("paddedRange", () => {
  it("covers all series with a margin at both ends", () => {
    const [low, high] = paddedRange([[10, 20], new Float32Array([5, 15])]);
    expect(low).toBeLessThan(5);
    expect(high).toBeGreaterThan(20);
    expect(low).toBeCloseTo(5 - 15 * 0.06);
    expect(high).toBeCloseTo(20 + 15 * 0.06);
  });

  it("does not return a zero-height range for a constant array", () => {
    const [low, high] = paddedRange([[150, 150, 150]]);
    expect(high - low).toBeGreaterThan(0);
    expect(low).toBeLessThan(150);
    expect(high).toBeGreaterThan(150);
    const [zeroLow, zeroHigh] = paddedRange([[0, 0]]);
    expect(zeroHigh - zeroLow).toBeGreaterThan(0);
  });

  it("ignores non-finite values; returns 0 to 1 when there is no data", () => {
    const [low, high] = paddedRange([[Number.NaN, 2, Number.POSITIVE_INFINITY, 4]]);
    expect(low).toBeLessThan(2);
    expect(high).toBeGreaterThan(4);
    expect(high).toBeLessThan(5);
    expect(paddedRange([])).toEqual([0, 1]);
    expect(paddedRange([[Number.NaN]])).toEqual([0, 1]);
  });
});

describe("linePath", () => {
  it("converts points to an SVG path", () => {
    expect(linePath([1, 2, 3], (i) => i * 10, (v) => 100 - v)).toBe("M0,99L10,98L20,97");
  });

  it("breaks the line at non-finite values", () => {
    expect(linePath([1, Number.NaN, 3, 4], (i) => i, (v) => v)).toBe("M0,1M2,3L3,4");
    expect(linePath([], (i) => i, (v) => v)).toBe("");
  });
});

describe("binFrequencyHz", () => {
  const format = { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2048 };

  it("returns the channel frequency at full resolution", () => {
    expect(binFrequencyHz(format, 2048, 1024)).toBe(1_420_405_000);
    expect(binFrequencyHz(format, 2048, 0)).toBe(1_420_405_000 - 1_200_000);
  });

  it("returns the block centre frequency for the preview", () => {
    // 256-point preview: a block is 8 channels, the first block's centre is at channel 3.5.
    expect(binFrequencyHz(format, 256, 0)).toBeCloseTo(1_420_405_000 - 1_200_000 + 3.5 * 1171.875, 6);
    expect(binFrequencyHz(format, 256, 128)).toBeCloseTo(1_420_405_000 + 3.5 * 1171.875, 6);
  });
});

describe("valuesInBand", () => {
  const axis = { centerFrequencyHz: 1000, sampleRateHz: 8, channels: 8 };

  it("keeps the points inside the frequency window", () => {
    // Channels lie at 996 … 1003 Hz.
    expect(valuesInBand([0, 1, 2, 3, 4, 5, 6, 7], axis, 999, 1001)).toEqual([3, 4, 5]);
    expect(valuesInBand([0, 1, 2, 3, 4, 5, 6, 7], axis, 2000, 3000)).toEqual([]);
  });
});

describe("clampWindow", () => {
  it("centres the window and keeps it inside the band", () => {
    expect(clampWindow(50, 20, [0, 100], 4)).toEqual([40, 60]);
    expect(clampWindow(5, 20, [0, 100], 4)).toEqual([0, 20]);
    expect(clampWindow(99, 20, [0, 100], 4)).toEqual([80, 100]);
  });

  it("limits the width to the minimum and to the band", () => {
    expect(clampWindow(50, 1, [0, 100], 4)).toEqual([48, 52]);
    expect(clampWindow(50, 500, [0, 100], 4)).toEqual([0, 100]);
  });
});

describe("zoomAbout", () => {
  it("keeps the anchor at the same place on the axis", () => {
    // Anchor a quarter of the way in stays a quarter of the way in.
    expect(zoomAbout([0, 100], 25, 0.5, [0, 100], 4)).toEqual([12.5, 62.5]);
    expect(zoomAbout([40, 60], 50, 2, [0, 100], 4)).toEqual([30, 70]);
  });

  it("stays inside the band, respects the minimum and ends at the full band", () => {
    expect(zoomAbout([80, 100], 99, 2, [0, 100], 4)).toEqual([60, 100]);
    expect(zoomAbout([48, 52], 50, 0.1, [0, 100], 4)).toEqual([48, 52]);
    expect(zoomAbout([20, 80], 50, 2, [0, 100], 4)).toBeNull();
  });
});

describe("decimateMinMax", () => {
  it("keeps one point per column when there are fewer points than columns", () => {
    const d = decimateMinMax(Float32Array.from([1, 5, 2]), 10);
    expect(Array.from(d.min)).toEqual([1, 5, 2]);
    expect(Array.from(d.max)).toEqual([1, 5, 2]);
  });

  it("never loses a single high value: each column keeps its min and max", () => {
    const values = new Float32Array(1000).fill(1);
    values[503] = 50;
    values[10] = -4;
    const d = decimateMinMax(values, 10);
    expect(d.min.length).toBe(10);
    expect(Math.max(...d.max)).toBe(50);
    expect(Math.min(...d.min)).toBe(-4);
    // columns tile the input: first of column k+1 is last of column k plus one
    for (let k = 1; k < 10; k += 1) expect(d.first[k]).toBe(d.last[k - 1] + 1);
    expect(d.last[9]).toBe(999);
  });

  it("ignores non-finite values", () => {
    const d = decimateMinMax(Float32Array.from([Number.NaN, 2, 3, Number.NaN]), 2);
    expect(d.min[0]).toBe(2);
    expect(d.max[1]).toBe(3);
    expect(d.max[1]).toBe(3);
  });
});
