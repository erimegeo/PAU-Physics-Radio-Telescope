/**
 * CSV of a run: the Calibrated stage on the LSR velocity grid, after a commented header (`# ` lines) with
 * the observation and its source, the processing time, every parameter and the data pack. Cells are empty
 * where a value is undefined (no spectrum averaged at that velocity, or outside the pack's grid).
 */

import { formatNumber } from "../lib/format";
import { sourceLabel, type ObservationMeta, type PackSky, type SourceKind } from "../lib/observation";
import { type CalibrationRequest, type ReferenceRequest, type SpectrumRange } from "./api";
import { CONSTANTS } from "./form";
import { gridOf, type Run } from "./plotData";

export const CSV_COLUMNS = ["v_lsr_kms", "coverage", "a", "b", "baseline_k", "t_a_k", "t_b_k", "model_t_b_k", "residual_k"];

/** The observation as the header names it. */
export type CsvObservation = Pick<ObservationMeta, "id" | "targetName" | "startedAt" | "source" | "synthetic" | "hardware">;

/** A recording's source as the app names it, the sky pack with its version: "Synthetic · hi4pi-sky v1 sky". */
export function sourceName(source: SourceKind, sky: PackSky | null | undefined): string {
  return sourceLabel(source, sky && { name: `${sky.name} v${sky.version}` });
}

function spectra(ranges: SpectrumRange[]): string {
  return `spectra ${ranges.map(([from, to]) => `${from}–${to}`).join(", ")}`;
}

function referenceText(reference: ReferenceRequest, calibration: CalibrationRequest): string {
  if (reference.kind === "same") return `other spectra of the same recording, ${spectra(reference.ranges)}`;
  // The fit finds the scale on the load itself; a typed value is not used.
  const load = reference.kind === "load" && calibration.kind !== "fit" ? `, T_sys on the load ${reference.tSysLoadK === null ? "from the calibration" : `${reference.tSysLoadK} K`}` : "";
  return `${reference.kind === "sky" ? "sky" : "load"} recording ${reference.id}, ${spectra(reference.ranges)}${load}`;
}

function calibrationText(calibration: CalibrationRequest): string {
  if (calibration.kind === "manual") return `manual T_sys ${calibration.tSysK} K`;
  if (calibration.kind === "fit") return "least-squares fit to the sky model";
  const { hot, cold } = calibration;
  return `Y factor; hot ${hot.id} ${spectra(hot.ranges)}, T_hot ${calibration.tHotK} K; cold ${cold.id} ${spectra(cold.ranges)}, T_cold ${calibration.tColdK} K`;
}

/** One header value (or CSV cell) on one line. */
export function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ");
}

/** The terminal velocity and the threshold crossing, with the method and its source; or why there is none. */
function tangentText(run: Run): string[] {
  const { tangent, tangentNote, smoothingSpanKms } = run.response.result;
  if (!tangent) return [`Terminal velocity: none. ${tangentNote ?? ""}`];
  const [lo, hi] = tangent.fitWindowKms;
  return [
    `Terminal velocity: v_t = ${velocity(tangent.vMaxKms)} km/s from an error-function fit to the edge of T_B, T(v) = sum of a_i erfc((v - v_t)/w_i), a_i >= 0, fixed widths w_i = 6.3, 12.3 and 25.9 km/s, over ${velocity(lo)} to ${velocity(hi)} km/s (40 km/s below to 30 km/s above the threshold crossing); fit rms ${formatNumber(tangent.fitRmsK, 2)} K (McClure-Griffiths and Dickey 2007, ApJ 671, 427, Eq. 4)`,
    `Threshold crossing (for comparison): ${velocity(tangent.thresholdVKms)} km/s, where T_B smoothed over ${smoothingSpanKms || tangent.smoothingKms} km/s falls below ${formatNumber(tangent.thresholdK, 2)} K; brightness-threshold methods over-estimate the terminal velocity (McClure-Griffiths and Dickey 2007)`,
  ];
}

function cell(value: number): string {
  return Number.isFinite(value) ? String(value) : "";
}

/** Velocities to 0.001 km/s; one that rounds to zero is "0.000", not "-0.000". */
function velocity(value: number): string {
  return formatNumber(Math.abs(value) < 0.0005 ? 0 : value, 3);
}

export function processingCsv(observation: CsvObservation, run: Run): string {
  const { request, response } = run;
  const { result, sky } = response;
  const { params } = request;
  const preset = Object.values(CONSTANTS).find((c) => c.r0Kpc === params.r0Kpc && c.v0Kms === params.v0Kms);
  const [lo, hi] = result.lineWindowKms;
  const header = [
    "HI profile from the data processing screen (PAU radio telescope)",
    `Observation: ${observation.id}`,
    `Target: ${observation.targetName.trim() || "Untitled observation"}`,
    `Source: ${
      observation.source === "synthetic"
        ? `${sourceName("synthetic", observation.synthetic?.sky)} (simulated, not a measurement)`
        : `real recording (${sourceName(observation.source, null)})`
    }`,
    `Recording started: ${observation.startedAt}`,
    `Processed: ${run.processedAt}`,
    `ON: ${spectra(response.onRanges)}${request.target ? ` (target l = ${request.target.lDeg}°, b = ${request.target.bDeg}°)` : ""}`,
    `Mean direction: l = ${formatNumber(response.direction.lDeg, 2)}°, b = ${formatNumber(response.direction.bDeg, 2)}°`,
    `Reference: ${referenceText(request.reference, request.calibration)}`,
    `Calibration: ${calibrationText(request.calibration)}; ${request.reference.kind === "load" ? "System temperature on the load" : "T_sys"} = ${formatNumber(result.tSysK, 2)} K${result.tRxK === null ? "" : `, T_rx = ${formatNumber(result.tRxK, 2)} K`}`,
    `Flagging: k = ${params.maskK}, window ${params.maskWindow} spectra; ${formatNumber(result.flaggedFraction * 100, 2)} % flagged`,
    `Main-beam efficiency eta = ${params.eta} (${params.eta === observation.hardware.mainBeamEfficiency ? "dish setting of the observation; recordings made before 0.5.0 assume 0.7" : "entered for this run"})`,
    `Baseline: degree ${params.baselineDegree}; line window ${velocity(lo)} to ${velocity(hi)} km/s (${params.lineWindowKms ? "manual" : "from the sky model"})`,
    `Rotation constants: R0 = ${params.r0Kpc} kpc, V0 = ${params.v0Kms} km/s${preset ? ` (${preset.label})` : ""}; tangent smoothing ${params.tangentSmoothingKms} km/s`,
    ...tangentText(run),
    `Beam FWHM: ${formatNumber(response.beamFwhmDeg, 2)}°`,
    sky
      ? `Data pack: ${sky.name} v${sky.version}, SHA-256 ${sky.sha256}, effective resolution ${formatNumber(sky.effectiveFwhmDeg, 2)}°`
      : "Data pack: none",
    ...(sky?.attribution ? [`Data pack attribution (the pack used for this run): ${sky.attribution}`] : []),
    ...response.warnings.map((warning) => `Warning: ${warning}`),
  ];

  const grid = gridOf(run);
  const rows = grid.v.map((v, j) => {
    const covered = grid.coverage[j] > 0;
    const data = (values: number[]) => (covered ? cell(values[j]) : "");
    return [velocity(v), cell(grid.coverage[j]), data(result.a), data(result.b), cell(result.baseline[j]), data(result.tA), data(result.tB), cell(grid.model[j]), cell(grid.residual[j])].join(",");
  });
  return [...header.map((text) => `# ${oneLine(text)}`), CSV_COLUMNS.join(","), ...rows].join("\n") + "\n";
}

/** File name offered in the save dialog. */
export function csvFileName(observation: CsvObservation): string {
  const name = observation.targetName.trim().replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  return `${name || "observation"}-${observation.id.slice(0, 8)}-processed.csv`;
}
