/** The Results readout of a run, with units: velocities to 0.1 km/s, temperatures to 0.01 K, R to 0.01 kpc. */

import { formatNumber } from "../lib/format";
import type { Run } from "./plotData";

export const kms = (value: number) => `${formatNumber(value, 1)} km/s`;
export const kelvin = (value: number) => `${formatNumber(value, 2)} K`;
export const degrees = (value: number) => `${formatNumber(value, 2)}°`;

/** Label and value rows; the tangent note and the warnings are shown below them. */
export function resultRows(run: Run): [string, string][] {
  const { request, response } = run;
  const { result, sky, direction } = response;
  const tangent = result.tangent;
  const rows: [string, string][] = [];
  if (tangent) {
    rows.push(
      ["v_max", kms(tangent.vMaxKms)],
      ["Threshold", `${kelvin(tangent.thresholdK)} (3σ, at least 1 K)`],
      ["Smoothing", kms(tangent.smoothingKms)],
      ["R", `${formatNumber(tangent.rKpc, 2)} kpc`],
      ["V(R)", kms(tangent.vKms)],
    );
  }
  rows.push(
    ["Mean l, b", `${degrees(direction.lDeg)}, ${degrees(direction.bDeg)}`],
    ["rms of T_B", kelvin(result.rmsK)],
    ["Expected rms (radiometer, T_B)", kelvin(result.expectedRmsK)],
    ["Flagged", `${formatNumber(result.flaggedFraction * 100, 2)} %`],
    [request.reference.kind === "load" ? "T_sys on the load" : "T_sys", kelvin(result.tSysK)],
  );
  if (result.tRxK !== null) rows.push(["T_rx", kelvin(result.tRxK)]);
  rows.push(["Data pack", sky ? `${sky.name} v${sky.version}, ${degrees(sky.effectiveFwhmDeg)} resolution` : "None"]);
  return rows;
}
