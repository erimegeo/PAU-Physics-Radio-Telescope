import { describe, expect, it } from "vitest";
import type { TangentPoint } from "./api";
import { curveCsv, curveFileName, LITERATURE_LABEL, literatureCurve, modelLabel } from "./curve";

const POINT: TangentPoint = {
  id: "33333333-3333-4333-8333-333333333333",
  targetName: "l = 30°",
  startedAt: "2026-12-08T20:00:00.000Z",
  source: "sdr",
  sky: null,
  lDeg: 30,
  bDeg: 0.25,
  vMaxKms: 110,
  thresholdVKms: 128.5,
  smoothingKms: 2.5,
  thresholdK: 1,
  rKpc: 4.25,
  vKms: 220,
};

describe("rotation curve", () => {
  it("labels the flat model with V0 and the constants' name", () => {
    expect(modelLabel("iau")).toBe("Flat, V0 = 220 km/s (IAU)");
    expect(modelLabel("reid")).toBe("Flat, V0 = 236 km/s (Reid et al. 2019)");
  });

  it("gives the published HI rotation curve over 3 to 8 kpc with the IAU constants only", () => {
    // Θ(R) = Θ0·(0.171·R/R0 + 0.889), R0 = 8.5 kpc, Θ0 = 220 km/s.
    const iau = literatureCurve("iau");
    expect(iau?.map(([r]) => r)).toEqual([3, 8]);
    expect(iau?.[0][1]).toBeCloseTo(220 * (0.171 * (3 / 8.5) + 0.889), 9);
    expect(iau?.[1][1]).toBeCloseTo(230.987, 3);
    expect(literatureCurve("reid")).toBeNull();
    expect(LITERATURE_LABEL).toBe("HI rotation curve, McClure-Griffiths & Dickey 2016 (3–8 kpc)");
  });

  it("writes one row per point under a header naming the constants and their sources", () => {
    const sky = { name: "hi4pi-sky", version: 1, sha256: "ab".repeat(32), eta: 0.7 };
    const quoted: TangentPoint = { ...POINT, id: "44444444-4444-4444-8444-444444444444", targetName: 'Cygnus, "arm"\nX', source: "synthetic", sky, lDeg: 60, rKpc: 7.06 };
    const lines = curveCsv([POINT, quoted], "reid").trimEnd().split("\n");
    const header = lines.filter((line) => line.startsWith("# "));
    expect(header).toContain("# Constants: R0 = 8.15 kpc, V0 = 236 km/s (Reid et al. 2019, ApJ 885, 131)");
    expect(header).toContain("# Model: flat rotation curve, V = V0 = 236 km/s");
    expect(header.join("\n")).toContain("R = R0 sin l, V = v_t + V0 sin l");
    expect(header.join("\n")).toContain("error-function fit to the edge of T_B (McClure-Griffiths and Dickey 2007, ApJ 671, 427, Eq. 4)");
    expect(header).toContain(
      "# Literature: HI rotation curve Θ(R)/Θ0 = 0.171 (R/R0) + 0.889 for 3 kpc < R < 8 kpc (McClure-Griffiths and Dickey 2016, ApJ 831, 124, section 5.1), derived with the IAU constants; not drawn with these constants",
    );
    const table = lines.slice(header.length);
    expect(header).toContain("# Source: SDR for a recording of the sky; Synthetic for a simulated recording, not a measurement, with the data pack whose sky it simulated");
    expect(table[0]).toBe("observation_id,target,started_at,source,l_deg,b_deg,v_t_kms,threshold_v_kms,smoothing_kms,threshold_k,r_kpc,v_kms");
    expect(table[1]).toBe("33333333-3333-4333-8333-333333333333,l = 30°,2026-12-08T20:00:00.000Z,SDR,30,0.25,110,128.5,2.5,1,4.25,220");
    // A name with a comma, a quote or a line break is quoted, so the row keeps its columns.
    expect(table[2]).toBe('44444444-4444-4444-8444-444444444444,"Cygnus, ""arm"" X",2026-12-08T20:00:00.000Z,Synthetic · hi4pi-sky v1 sky,60,0.25,110,128.5,2.5,1,7.06,220');
    expect(table).toHaveLength(3);
    const iau = curveCsv([], "iau");
    expect(iau).toContain("# Constants: R0 = 8.5 kpc, V0 = 220 km/s (IAU values of Kerr and Lynden-Bell 1986, MNRAS 221, 1023)");
    expect(iau).toContain("section 5.1), derived with the IAU constants; drawn on the plot\n");
  });

  it("offers a file name with the constants", () => {
    expect(curveFileName("iau")).toBe("rotation-curve-iau.csv");
    expect(curveFileName("reid")).toBe("rotation-curve-reid.csv");
  });
});
