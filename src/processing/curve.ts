/**
 * The rotation curve pane's text and models: the label of the flat model, the published HI rotation curve,
 * and the CSV of the points, with the constants and their sources in a commented header.
 */

import type { TangentPoint } from "./api";
import { oneLine, sourceName } from "./csv";
import { CONSTANTS, type ConstantsPreset } from "./form";

export const CURVE_COLUMNS = ["observation_id", "target", "started_at", "source", "l_deg", "b_deg", "v_t_kms", "threshold_v_kms", "smoothing_kms", "threshold_k", "r_kpc", "v_kms"];

export const LITERATURE_LABEL = "HI rotation curve, McClure-Griffiths & Dickey 2016 (3–8 kpc)";
const LITERATURE_SOURCE = "McClure-Griffiths and Dickey 2016, ApJ 831, 124, section 5.1";

/** "Flat, V0 = 220 km/s (IAU)": a flat curve at V0. */
export function modelLabel(preset: ConstantsPreset): string {
  const { v0Kms, name } = CONSTANTS[preset];
  return `Flat, V0 = ${v0Kms} km/s (${name})`;
}

/**
 * The ends [R (kpc), Θ (km/s)] of Θ(R)/Θ0 = 0.171·(R/R0) + 0.889 over 3 kpc < R < 8 kpc (McClure-Griffiths and
 * Dickey 2016, §5.1), a straight line; `null` with constants other than the IAU ones the fit was derived with.
 */
export function literatureCurve(preset: ConstantsPreset): [number, number][] | null {
  if (preset !== "iau") return null;
  const { r0Kpc, v0Kms } = CONSTANTS.iau;
  return [3, 8].map((r) => [r, v0Kms * (0.171 * (r / r0Kpc) + 0.889)]);
}

/** One cell; a target name on one line, quoted when it holds a comma or a quote. */
function text(value: string): string {
  const one = oneLine(value);
  return /[",]/.test(one) ? `"${one.replace(/"/g, '""')}"` : one;
}

export function curveCsv(points: TangentPoint[], preset: ConstantsPreset): string {
  const { r0Kpc, v0Kms, source } = CONSTANTS[preset];
  const header = [
    "Rotation curve from the data processing screen (PAU radio telescope)",
    `Constants: R0 = ${r0Kpc} kpc, V0 = ${v0Kms} km/s (${source})`,
    "Tangent-point method (Binney and Merrifield 1998): R = R0 sin l, V = v_t + V0 sin l; l is the mean longitude of each observation's ON spectra, v_t the terminal velocity from an error-function fit to the edge of T_B (McClure-Griffiths and Dickey 2007, ApJ 671, 427, Eq. 4); threshold_v_kms, for comparison, is the largest LSR velocity where T_B smoothed over smoothing_kms exceeds threshold_k",
    "Source: SDR for a recording of the sky; Synthetic for a simulated recording, not a measurement, with the data pack whose sky it simulated",
    `Model: flat rotation curve, V = V0 = ${v0Kms} km/s`,
    `Literature: HI rotation curve Θ(R)/Θ0 = 0.171 (R/R0) + 0.889 for 3 kpc < R < 8 kpc (${LITERATURE_SOURCE}), derived with the IAU constants; ${literatureCurve(preset) ? "drawn on the plot" : "not drawn with these constants"}`,
  ];
  const rows = points.map((p) =>
    [p.id, text(p.targetName), p.startedAt, text(sourceName(p.source, p.sky)), p.lDeg, p.bDeg, p.vMaxKms, p.thresholdVKms, p.smoothingKms, p.thresholdK, p.rKpc, p.vKms].join(","),
  );
  return [...header.map((line) => `# ${line}`), CURVE_COLUMNS.join(","), ...rows].join("\n") + "\n";
}

/** File name offered in the save dialog. */
export function curveFileName(preset: ConstantsPreset): string {
  return `rotation-curve-${preset}.csv`;
}
