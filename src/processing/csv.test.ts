import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, csvFileName, processingCsv, sourceName } from "./csv";
import { META, RUN } from "./fixtures";
import type { Run } from "./plotData";
import type { ObservationMeta } from "../lib/observation";

function split(csv: string) {
  const lines = csv.trimEnd().split("\n");
  const header = lines.filter((line) => line.startsWith("# "));
  return { header: header.join("\n"), table: lines.slice(header.length) };
}

describe("processingCsv", () => {
  it("writes the Calibrated stage on the velocity grid under a commented header", () => {
    const { header, table } = split(processingCsv(META, RUN));
    expect(table[0]).toBe(CSV_COLUMNS.join(","));
    expect(table[0]).toBe("v_lsr_kms,coverage,a,b,baseline_k,t_a_k,t_b_k,model_t_b_k,residual_k");
    expect(table).toHaveLength(4);
    expect(table[2]).toBe("-0.500,600,1.25,0.25,0.5,37.5,53.5,52.75,0.75");
    expect(table[1]).toBe("-1.000,600,1,0.5,0.5,0,0,0,0");

    for (const text of [
      `# Observation: ${META.id}`,
      "# Target: l = 30°",
      "# Source: Synthetic (simulated, not a measurement)",
      "# Processed: 2026-12-08T12:00:00Z",
      "# ON: spectra 100–400 (target l = 30°, b = 0°)",
      "# Reference: sky recording 44444444-4444-4444-8444-444444444444, spectra 0–300, 400–600",
      "# Calibration: Y factor; hot 55555555-5555-4555-8555-555555555555 spectra 0–60, T_hot 290 K; cold 66666666-6666-4666-8666-666666666666 spectra 0–60, T_cold 10 K; T_sys = 150.00 K, T_rx = 140.00 K",
      "# Flagging: k = 5, window 61 spectra; 12.50 % flagged",
      "# Main-beam efficiency eta = 0.7 (dish setting of the observation; recordings made before 0.5.0 assume 0.7)",
      "# Baseline: degree 1; line window -60.000 to 140.000 km/s (manual)",
      "# Rotation constants: R0 = 8.5 kpc, V0 = 220 km/s (IAU: 8.5 kpc, 220 km/s (Kerr and Lynden-Bell 1986)); tangent smoothing 2.5 km/s",
      `# Data pack: hi4pi-sky v1, SHA-256 ${"ab".repeat(32)}, effective resolution 10.00°`,
      "# Data pack attribution (the pack used for this run): HI4PI Collaboration 2016, A&A 594, A116",
      "# Warning: The data pack is coarser than the beam; the model uses the pack's resolution.",
      "# Terminal velocity: v_t = 110.000 km/s from an error-function fit to the edge of T_B, T(v) = sum of a_i erfc((v - v_t)/w_i), a_i >= 0, fixed widths w_i = 6.3, 12.3 and 25.9 km/s, over 88.500 to 158.500 km/s (40 km/s below to 30 km/s above the threshold crossing); fit rms 0.13 K (McClure-Griffiths and Dickey 2007, ApJ 671, 427, Eq. 4)",
      "# Threshold crossing (for comparison): 128.500 km/s, where T_B smoothed over 2.5 km/s falls below 1.00 K; brightness-threshold methods over-estimate the terminal velocity (McClure-Griffiths and Dickey 2007)",
    ]) {
      expect(header).toContain(text);
    }
  });

  it("leaves cells empty where nothing was averaged or the model has no value, and names no pack without one", () => {
    const result = { ...RUN.response.result, velocity: { v0Kms: -1, dvKms: 0.5, values: [600, 0, 598] } };
    const run: Run = { ...RUN, response: { ...RUN.response, result, modelK: null, modelTBOnGrid: null, sky: null, warnings: [] } };
    const { header, table } = split(processingCsv({ ...META, targetName: " \n" }, run));
    expect(table[2]).toBe("-0.500,0,,,0.5,,,,");
    expect(table[3]).toBe("0.000,598,1,0,0.5,0,0,,");
    // A grid point a hair below zero prints without a sign.
    const nearZero: Run = { ...run, response: { ...run.response, result: { ...result, velocity: { ...result.velocity, v0Kms: -1.0002 } } } };
    expect(split(processingCsv(META, nearZero)).table[3]).toMatch(/^0\.000,/);
    expect(header).toContain("# Data pack: none");
    expect(header).toContain("# Target: Untitled observation");
    expect(header).not.toContain("attribution");
  });

  it("says why there is no terminal velocity", () => {
    const result = { ...RUN.response.result, tangent: null, tangentNote: "No tangent velocity: the edge fit ended at the edge of its window 30.3 to 100.3 km/s, so the profile has no clear edge there." };
    const { header } = split(processingCsv(META, { ...RUN, response: { ...RUN.response, result } }));
    expect(header).toContain("# Terminal velocity: none. No tangent velocity: the edge fit ended at the edge of its window 30.3 to 100.3 km/s");
    expect(header).not.toContain("Threshold crossing");
  });

  it("keeps every header value on its own line", () => {
    const { header } = split(processingCsv({ ...META, targetName: "Cygnus\nX" }, RUN));
    expect(header).toContain("# Target: Cygnus X");
  });

  it("names the load's system temperature, marks only the default eta as assumed and keeps an older run without attribution", () => {
    const run: Run = {
      ...RUN,
      request: {
        ...RUN.request,
        reference: { kind: "load", id: "x", ranges: [[0, 10]], tSysLoadK: null },
        calibration: { kind: "manual", tSysK: 150 },
        params: { ...RUN.request.params, eta: 0.8 },
      },
      response: { ...RUN.response, sky: RUN.response.sky && { ...RUN.response.sky, attribution: "" } },
    };
    const { header } = split(processingCsv(META, run));
    expect(header).toContain("# Calibration: manual T_sys 150 K; System temperature on the load = 150.00 K, T_rx = 140.00 K");
    expect(header).toContain("# Main-beam efficiency eta = 0.8 (entered for this run)\n");
    expect(header).not.toContain("attribution");
  });

  it("takes a non-default eta recorded with the observation as the dish setting", () => {
    const meta = { ...META, hardware: { ...META.hardware, mainBeamEfficiency: 0.62 } };
    const run: Run = { ...RUN, request: { ...RUN.request, params: { ...RUN.request.params, eta: 0.62 } } };
    expect(split(processingCsv(meta, run)).header).toContain(
      "# Main-beam efficiency eta = 0.62 (dish setting of the observation; recordings made before 0.5.0 assume 0.7)\n",
    );
    expect(split(processingCsv(meta, RUN)).header).toContain("# Main-beam efficiency eta = 0.7 (entered for this run)\n");
  });

  it("names the source: a synthetic recording as simulated, with the sky pack it simulated", () => {
    const sky = { name: "hi4pi-sky", version: 1, sha256: "ab".repeat(32), eta: 0.7 };
    const synthetic = { ...META, synthetic: { sky } as ObservationMeta["synthetic"] };
    expect(split(processingCsv(synthetic, RUN)).header).toContain("# Source: Synthetic · hi4pi-sky v1 sky (simulated, not a measurement)\n");
    expect(split(processingCsv({ ...META, source: "sdr" }, RUN)).header).toContain("# Source: real recording (SDR)\n");
    expect([sourceName("sdr", null), sourceName("synthetic", null), sourceName("synthetic", { ...sky, version: 2 })]).toEqual([
      "SDR",
      "Synthetic",
      "Synthetic · hi4pi-sky v2 sky",
    ]);
  });

  it("names the system temperature typed for a load only where the calibration uses it", () => {
    const load = (calibration: Run["request"]["calibration"]) =>
      split(processingCsv(META, { ...RUN, request: { ...RUN.request, reference: { kind: "load", id: "x", ranges: [[0, 10]], tSysLoadK: 300 }, calibration } })).header;
    expect(load({ kind: "manual", tSysK: 150 })).toContain("# Reference: load recording x, spectra 0–10, T_sys on the load 300 K\n");
    // The fit finds the scale itself.
    const fit = load({ kind: "fit" });
    expect(fit).toContain("# Reference: load recording x, spectra 0–10\n");
    expect(fit).not.toContain("T_sys on the load");
    expect(fit).toContain("# Calibration: least-squares fit to the sky model; System temperature on the load = 150.00 K");
  });

  it("offers a file name from the target and the id", () => {
    expect(csvFileName({ ...META, id: "33333333-3333", targetName: "l = 30°, b = 0°" })).toBe("l-30-b-0-33333333-processed.csv");
    expect(csvFileName({ ...META, id: "abcdef0123", targetName: "" })).toBe("observation-abcdef01-processed.csv");
  });
});
