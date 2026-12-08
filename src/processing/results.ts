/** The Results readout of a run, with units: velocities to 0.1 km/s, temperatures to 0.01 K, R to 0.01 kpc. */

import { formatNumber } from "../lib/format";
import { CONSTANTS } from "./form";
import type { Run } from "./plotData";

export const kms = (value: number) => `${formatNumber(value, 1)} km/s`;
export const kelvin = (value: number) => `${formatNumber(value, 2)} K`;
export const degrees = (value: number) => `${formatNumber(value, 2)}°`;

/** Label and value rows; the tangent note and the warnings are shown below them. */
export function resultRows(run: Run): [string, string][] {
  const { request, response } = run;
  const { result, sky, direction } = response;
  const tangent = result.tangent;
  const { r0Kpc, v0Kms } = request.params;
  const preset = Object.values(CONSTANTS).find((c) => c.r0Kpc === r0Kpc && c.v0Kms === v0Kms);
  const rows: [string, string][] = [];
  if (tangent) {
    rows.push(
      ["Terminal velocity v_t", kms(tangent.vMaxKms)],
      ["Edge fit rms", kelvin(tangent.fitRmsK)],
      ["Threshold crossing (for comparison)", `${kms(tangent.thresholdVKms)} at ${kelvin(tangent.thresholdK)}`],
      // The span the boxcar averaged; older files only have the requested width.
      ["Smoothing", kms(result.smoothingSpanKms || tangent.smoothingKms)],
      ["R", `${formatNumber(tangent.rKpc, 2)} kpc`],
      ["V(R)", kms(tangent.vKms)],
      ["R0, V0", `${r0Kpc} kpc, ${v0Kms} km/s${preset ? ` (${preset.name})` : ""}`],
    );
  }
  rows.push(
    ["Mean l, b", `${degrees(direction.lDeg)}, ${degrees(direction.bDeg)}`],
    ["rms of T_B (outside the line window)", kelvin(result.rmsK)],
    ...(response.residualRmsK === null ? [] : [["rms of residual (T_B − model, line window)", kelvin(response.residualRmsK)] as [string, string]]),
    ["Expected rms (radiometer, T_B)", kelvin(result.expectedRmsK)],
    ["Flagged", `${formatNumber(result.flaggedFraction * 100, 2)} %`],
    [request.reference.kind === "load" ? "T_sys on the load" : "T_sys", kelvin(result.tSysK)],
  );
  if (result.tRxK !== null) rows.push(["T_rx", kelvin(result.tRxK)]);
  rows.push(["Data pack", sky ? `${sky.name} v${sky.version}, ${degrees(sky.effectiveFwhmDeg)} resolution` : "None"]);
  return rows;
}
