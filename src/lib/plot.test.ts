import { describe, expect, it } from "vitest";
import { binFrequencyHz, linePath, niceTicks, paddedRange } from "./plot";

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
