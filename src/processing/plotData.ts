/**
 * What the main pane plots for each stage of a run. The pipeline's results on the LSR velocity grid
 * are drawn by `SpectrumPlot` on a frequency axis whose channels are the grid points (radio convention
 * about the rest frequency), turned so that v_LSR increases to the right as on the usual HI profile.
 * The only quantity derived here is the residual T_B − model/η; points without data are gaps.
 */

import type { PlotBand, PlotMarker, PlotSeries } from "../components/SpectrumPlot";
import { formatNumber } from "../lib/format";
import type { SpectrumFormat, Unit } from "../lib/observation";
import type { FrequencyAxis } from "../lib/plot";
import { C_KMS, frequencyHz } from "../lib/velocity";
import type { ProcessRequest, ProcessResponse, Profile } from "./api";

/** A request and the response it produced, as shown on screen. */
export type Run = { request: ProcessRequest; response: ProcessResponse; processedAt: string };

export type Stage = "raw" | "flagged" | "bandpass" | "calibrated";
export const STAGES: { id: Stage; label: string }[] = [
  { id: "raw", label: "Raw" },
  { id: "flagged", label: "Flagged" },
  { id: "bandpass", label: "Bandpass" },
  { id: "calibrated", label: "Calibrated" },
];

export type Overlay = "reference" | "residual" | "baseline" | "smoothed";
export type Overlays = Record<Overlay, boolean>;
export const DEFAULT_OVERLAYS: Overlays = { reference: true, residual: false, baseline: false, smoothed: true };

/** A plotted series; one with `overlay` is switched on and off from the pane header. */
export type Entry = PlotSeries & { overlay?: Overlay };

export type StageView = {
  axis: FrequencyAxis;
  xAxis: "frequency" | "velocity";
  unit: Unit;
  valueLabel?: string;
  /** Title of the horizontal axis; by default the plot's own. */
  xLabel?: string;
  /** Velocity increases to the right. */
  velocityRight?: boolean;
  entries: Entry[];
  bands: PlotBand[];
  /** `name` is the marker's entry in the legend. */
  markers: (PlotMarker & { name: string })[];
};

/** Columns on the velocity grid, ascending in velocity; NaN where undefined. */
export type Grid = {
  v: number[];
  coverage: number[];
  /** The pack's expected T_B, model/η. */
  model: number[];
  /** T_B − model/η where both exist. */
  residual: number[];
};

export function gridOf(run: Run): Grid {
  const { result, modelTBOnGrid } = run.response;
  const { v0Kms, dvKms, values: coverage } = result.velocity;
  const v = coverage.map((_, j) => v0Kms + j * dvKms);
  const model = v.map((_, j) => modelTBOnGrid?.[j] ?? Number.NaN);
  const residual = v.map((_, j) => (coverage[j] > 0 ? result.tB[j] - model[j] : Number.NaN));
  return { v, coverage, model, residual };
}

/** The frequency axis whose channels, in ascending frequency, are the points of `velocity` in descending velocity. */
export function gridAxis(velocity: Profile, restHz: number): FrequencyAxis {
  const n = velocity.values.length;
  const widthHz = (restHz * velocity.dvKms) / C_KMS;
  const middle = Math.floor(n / 2);
  return { centerFrequencyHz: frequencyHz(velocity.v0Kms + (n - 1 - middle) * velocity.dvKms, restHz), sampleRateHz: n * widthHz, channels: n };
}

/** A grid series in the order of `gridAxis`, with gaps where no spectrum was averaged; empty if the series is. */
export function onAxis(values: number[], coverage: number[]): number[] {
  if (values.length === 0) return [];
  return coverage.map((c, j) => (c > 0 && Number.isFinite(values[j]) ? values[j] : Number.NaN)).reverse();
}

/** 0 marks a channel flagged in every spectrum, not a measured power. */
function zeroAsGap(values: number[]): number[] {
  return values.map((value) => (value === 0 ? Number.NaN : value));
}

function kms(value: number): string {
  return `${formatNumber(value, 1)} km/s`;
}

/** The velocity stages' horizontal axis: v_LSR increasing to the right. */
const V_LSR = { xAxis: "velocity", xLabel: "v_LSR (km/s)", velocityRight: true } as const;

export function stageView(stage: Stage, run: Run, format: SpectrumFormat, restHz: number): StageView {
  const { result } = run.response;
  if (stage === "raw" || stage === "flagged") {
    const entries: Entry[] =
      stage === "raw"
        ? [
            { label: "ON mean", tone: "primary", values: result.rawMean },
            { label: "Reference mean (flagged channels removed)", tone: "context", values: zeroAsGap(result.refMean) },
          ]
        : [{ label: `ON mean, flagged removed (${formatNumber(result.flaggedFraction * 100, 2)} % flagged)`, tone: "primary", values: zeroAsGap(result.flaggedMean) }];
    return { axis: format, xAxis: "frequency", unit: format.unit, entries, bands: [], markers: [] };
  }

  const grid = gridOf(run);
  const axis = gridAxis(result.velocity, restHz);
  const line = (values: number[]) => onAxis(values, grid.coverage);
  const [lo, hi] = result.lineWindowKms;
  const bands: PlotBand[] = [{ lowHz: frequencyHz(hi, restHz), highHz: frequencyHz(lo, restHz), label: "Line window" }];
  if (stage === "bandpass") {
    const entries: Entry[] = [{ label: "a = P_on / P_ref", tone: "primary", values: line(result.a) }];
    if (result.aBaseline.length > 0) entries.push({ label: "Baseline fit", tone: "accent", values: line(result.aBaseline) });
    return { axis, ...V_LSR, unit: "raw", valueLabel: "Ratio P_on / P_ref", entries, bands, markers: [] };
  }

  const { params } = run.request;
  const entries: Entry[] = [{ label: "T_B", tone: "primary", values: line(result.tB) }];
  if (run.response.modelTBOnGrid) {
    entries.push({ label: "Reference (pack T_B)", tone: "accent", values: line(grid.model), overlay: "reference" });
    entries.push({ label: "Residual", tone: "context", values: line(grid.residual), overlay: "residual" });
  }
  // A degree-0 baseline is a constant, whose shape about its mean is zero.
  if (params.baselineDegree > 0 && result.tBBaseline.length > 0) {
    entries.push({ label: "Baseline shape (mean removed)", tone: "dashed", values: line(result.tBBaseline), overlay: "baseline" });
  }
  if (params.tangentSmoothingKms > 0 && result.tBSmoothed.length > 0) {
    // Older files lack the span averaged; they show the requested width.
    const span = result.smoothingSpanKms || params.tangentSmoothingKms;
    entries.push({ label: `T_B smoothed over ${kms(span)}`, tone: "fine", values: line(result.tBSmoothed), overlay: "smoothed" });
  }
  const tangent = result.tangent;
  const markers = tangent
    ? [
        { hz: frequencyHz(tangent.vMaxKms, restHz), label: `v_t ${kms(tangent.vMaxKms)}`, name: "Terminal velocity v_t (edge fit)" },
        { hz: frequencyHz(tangent.thresholdVKms, restHz), label: `threshold ${kms(tangent.thresholdVKms)}`, name: "Threshold crossing (for comparison)", quiet: true },
      ]
    : [];
  return { axis, ...V_LSR, unit: "kelvin", valueLabel: "Brightness temperature T_B (K)", entries, bands, markers };
}
