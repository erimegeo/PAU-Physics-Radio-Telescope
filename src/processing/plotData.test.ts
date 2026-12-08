import { describe, expect, it } from "vitest";
import { HI_REST_HZ } from "../lib/observation";
import { binFrequencyHz } from "../lib/plot";
import { velocityKms } from "../lib/velocity";
import { META, RUN } from "./fixtures";
import { gridAxis, gridOf, onAxis, stageView, type Run } from "./plotData";

const close = (values: number[], expected: number[]) => values.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 9));

describe("velocity grid on the plot's frequency axis", () => {
  it("puts grid point j at the channel of its velocity, highest velocity first", () => {
    const velocity = { v0Kms: -120.3, dvKms: 0.247, values: new Array(11).fill(1) };
    const axis = gridAxis(velocity, HI_REST_HZ);
    expect(axis.channels).toBe(11);
    for (let i = 0; i < 11; i += 1) {
      expect(velocityKms(binFrequencyHz(axis, 11, i), HI_REST_HZ)).toBeCloseTo(-120.3 + (10 - i) * 0.247, 6);
    }
  });

  it("reverses a series to that order and leaves gaps where nothing was averaged", () => {
    expect(onAxis([1, 2, 3, 4], [5, 0, 5, 5])).toEqual([4, 3, Number.NaN, 1]);
    expect(onAxis([], [5, 5])).toEqual([]);
  });
});

describe("gridOf", () => {
  it("takes the model on the grid from the response and subtracts it where both exist", () => {
    const grid = gridOf(RUN);
    expect(grid.v).toEqual([-1, -0.5, 0]);
    close(grid.model, [0, 52.75, 0]);
    close(grid.residual, [0, 0.75, 0]);
    const result = { ...RUN.response.result, velocity: { v0Kms: -1, dvKms: 0.5, values: [600, 0, 598] } };
    const gap: Run = { ...RUN, response: { ...RUN.response, result, modelTBOnGrid: [0, null, 0] } };
    expect(gridOf(gap).model[1]).toBeNaN();
    expect(gridOf(gap).residual[1]).toBeNaN();
    expect(gridOf({ ...RUN, response: { ...RUN.response, modelTBOnGrid: null } }).model).toEqual([Number.NaN, Number.NaN, Number.NaN]);
  });
});

describe("stageView", () => {
  const view = (stage: Parameters<typeof stageView>[0], run = RUN) => stageView(stage, run, META.format, HI_REST_HZ);
  const labels = (stage: Parameters<typeof stageView>[0], run = RUN) => view(stage, run).entries.map((e) => [e.label, e.tone, e.overlay ?? null]);

  it("plots the raw and flagged means against frequency, with all-flagged channels as gaps", () => {
    expect(labels("raw")).toEqual([
      ["ON mean", "primary", null],
      ["Reference mean (flagged channels removed)", "context", null],
    ]);
    expect(view("raw").axis).toBe(META.format);
    expect(view("flagged").xAxis).toBe("frequency");
    expect(labels("flagged")).toEqual([["ON mean, flagged removed (12.50 % flagged)", "primary", null]]);
    const flagged = { ...RUN, response: { ...RUN.response, result: { ...RUN.response.result, flaggedMean: [1.5, 0] } } };
    expect(view("flagged", flagged).entries[0].values).toEqual([1.5, Number.NaN]);
  });

  it("plots the ratio with its baseline fit and the line window against v_LSR increasing to the right", () => {
    const bandpass = view("bandpass");
    expect([bandpass.xAxis, bandpass.xLabel, bandpass.velocityRight]).toEqual(["velocity", "v_LSR (km/s)", true]);
    expect(view("raw").velocityRight).toBeUndefined();
    expect(bandpass.valueLabel).toBe("Ratio P_on / P_ref");
    expect(labels("bandpass")).toEqual([
      ["a = P_on / P_ref", "primary", null],
      ["Baseline fit", "accent", null],
    ]);
    expect(bandpass.entries[0].values).toEqual([1, 1.25, 1]);
    const [band] = bandpass.bands;
    expect(band.label).toBe("Line window");
    expect(velocityKms(band.lowHz, HI_REST_HZ)).toBeCloseTo(140, 9);
    expect(velocityKms(band.highHz, HI_REST_HZ)).toBeCloseTo(-60, 9);
  });

  it("plots T_B with its overlays and marks v_t and, quieter, the threshold crossing", () => {
    expect(labels("calibrated")).toEqual([
      ["T_B", "primary", null],
      ["Reference (pack T_B)", "accent", "reference"],
      ["Residual", "context", "residual"],
      ["Baseline shape (mean removed)", "dashed", "baseline"],
      ["T_B smoothed over 2.5 km/s", "fine", "smoothed"],
    ]);
    const calibrated = view("calibrated");
    expect([calibrated.unit, calibrated.xLabel, calibrated.velocityRight]).toEqual(["kelvin", "v_LSR (km/s)", true]);
    expect(calibrated.entries[4].values).toEqual([0, 26.75, 0]);
    expect(calibrated.markers.map((m) => [m.label, m.name, m.quiet ?? false])).toEqual([
      ["v_t 110.0 km/s", "Terminal velocity v_t (edge fit)", false],
      ["threshold 128.5 km/s", "Threshold crossing (for comparison)", true],
    ]);
    expect(velocityKms(calibrated.markers[0].hz, HI_REST_HZ)).toBeCloseTo(110, 9);
    expect(velocityKms(calibrated.markers[1].hz, HI_REST_HZ)).toBeCloseTo(128.5, 9);
  });

  it("names the span the boxcar averaged and hides the baseline shape of a constant baseline", () => {
    const result = { ...RUN.response.result, smoothingSpanKms: 2.7 };
    const run: Run = { ...RUN, request: { ...RUN.request, params: { ...RUN.request.params, baselineDegree: 0 } }, response: { ...RUN.response, result } };
    const shown = labels("calibrated", run).map(([label]) => label);
    expect(shown).toContain("T_B smoothed over 2.7 km/s");
    expect(shown).not.toContain("Baseline shape (mean removed)");
    // An older file without the span shows the requested width.
    const older: Run = { ...RUN, response: { ...RUN.response, result: { ...RUN.response.result, smoothingSpanKms: 0 } } };
    expect(labels("calibrated", older).map(([label]) => label)).toContain("T_B smoothed over 2.5 km/s");
  });

  it("leaves out what the run does not have: no pack, no smoothing, an older file, no tangent", () => {
    const result = { ...RUN.response.result, tangent: null, tBSmoothed: [], tBBaseline: [], aBaseline: [] };
    const bare: Run = { ...RUN, request: { ...RUN.request, params: { ...RUN.request.params, tangentSmoothingKms: 0 } }, response: { ...RUN.response, modelK: null, modelTBOnGrid: null, result } };
    expect(labels("calibrated", bare)).toEqual([["T_B", "primary", null]]);
    expect(view("calibrated", bare).markers).toEqual([]);
    expect(labels("bandpass", bare)).toEqual([["a = P_on / P_ref", "primary", null]]);
  });
});
