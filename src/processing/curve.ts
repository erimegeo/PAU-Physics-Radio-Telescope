/**
 * The rotation curve pane's text: the label of the flat model and the CSV of the points, with the constants
 * and their sources in a commented header.
 */

import type { TangentPoint } from "./api";
import { CONSTANTS, type ConstantsPreset } from "./form";

export const CURVE_COLUMNS = ["observation_id", "target", "started_at", "l_deg", "b_deg", "v_max_kms", "smoothing_kms", "threshold_k", "r_kpc", "v_kms"];

/** "Flat, V0 = 220 km/s (IAU)": the only model drawn, a flat curve at V0. */
export function modelLabel(preset: ConstantsPreset): string {
  const { v0Kms, name } = CONSTANTS[preset];
  return `Flat, V0 = ${v0Kms} km/s (${name})`;
}

/** One cell; a target name on one line, quoted when it holds a comma or a quote. */
function text(value: string): string {
  const one = value.replace(/\s*[\r\n]+\s*/g, " ");
  return /[",]/.test(one) ? `"${one.replace(/"/g, '""')}"` : one;
}

export function curveCsv(points: TangentPoint[], preset: ConstantsPreset): string {
  const { r0Kpc, v0Kms, source } = CONSTANTS[preset];
  const header = [
    "Rotation curve from the data processing screen (PAU radio telescope)",
    `Constants: R0 = ${r0Kpc} kpc, V0 = ${v0Kms} km/s (${source})`,
    "Tangent-point method (Binney and Merrifield 1998): R = R0 sin l, V = v_max + V0 sin l; l is the mean longitude of each observation's ON spectra, v_max the largest LSR velocity where T_B smoothed over smoothing_kms exceeds threshold_k",
    `Model: flat rotation curve, V = V0 = ${v0Kms} km/s`,
  ];
  const rows = points.map((p) =>
    [p.id, text(p.targetName), p.startedAt, p.lDeg, p.bDeg, p.vMaxKms, p.smoothingKms, p.thresholdK, p.rKpc, p.vKms].join(","),
  );
  return [...header.map((line) => `# ${line}`), CURVE_COLUMNS.join(","), ...rows].join("\n") + "\n";
}

/** File name offered in the save dialog. */
export function curveFileName(preset: ConstantsPreset): string {
  return `rotation-curve-${preset}.csv`;
}
