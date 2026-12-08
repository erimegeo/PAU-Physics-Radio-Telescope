/**
 * Bindings for the processing commands (`src-tauri/src/processing_cmd.rs`). Command names and request
 * bodies are checked on both sides against the contract `src-tauri/tests/fixtures/ipc.json`; the
 * `processing.json` shape against `src-tauri/tests/fixtures/processing-file.json`, a rotation-curve point
 * against `src-tauri/tests/fixtures/tangent-point.json`.
 */

import { invoke } from "@tauri-apps/api/core";
import type { PackSky, Site, SourceKind } from "../lib/observation";

/** Spectrum indices [start, end). */
export type SpectrumRange = [number, number];

export type Direction = { lDeg: number; bDeg: number };

/** Spectra of a stored recording. */
export type Selection = { id: string; ranges: SpectrumRange[] };

export type ReferenceRequest =
  | { kind: "sky"; id: string; ranges: SpectrumRange[] }
  /** `tSysLoadK`: system temperature on the load [K]; `null` derives it from the calibration. */
  | { kind: "load"; id: string; ranges: SpectrumRange[]; tSysLoadK: number | null }
  /** Other spectra of the ON recording. */
  | { kind: "same"; ranges: SpectrumRange[] };

export type CalibrationRequest =
  | { kind: "manual"; tSysK: number }
  | { kind: "yFactor"; hot: Selection; cold: Selection; tHotK: number; tColdK: number }
  /** Fit to the sky model; needs a data pack. */
  | { kind: "fit" };

export type ProcessParams = {
  maskK: number;
  /** Odd number of spectra. */
  maskWindow: number;
  /** 0 to 3. */
  baselineDegree: number;
  /** LSR velocity range [km/s]; `null` derives it from the data pack's model. */
  lineWindowKms: [number, number] | null;
  /** Main-beam efficiency η (team value, not measured). */
  eta: number;
  r0Kpc: number;
  v0Kms: number;
  /** Boxcar width applied to T_B before the tangent search [km/s]; 0 for none. */
  tangentSmoothingKms: number;
};

export type ProcessRequest = {
  /** The ON observation. */
  id: string;
  onRanges: SpectrumRange[];
  /** Keeps the ON spectra within half the beam of it; fixed (drift) recordings only. */
  target: Direction | null;
  reference: ReferenceRequest;
  calibration: CalibrationRequest;
  /** Installed `hi-cube` data pack for the sky model; `null` for none. */
  pack: string | null;
  params: ProcessParams;
};

/** Values on the velocity grid v_j = v0Kms + j·dvKms [km/s]. */
export type Profile = { v0Kms: number; dvKms: number; values: number[] };

/**
 * `vMaxKms` is the terminal velocity v_t of the edge fit on the unsmoothed T_B over `fitWindowKms`; `thresholdVKms` the
 * threshold crossing on T_B smoothed over `smoothingKms` (threshold max(3·rmsK, 1 K), rmsK of the smoothed T_B), kept for
 * comparison. The fit fields are 0 in files written before the edge fit.
 */
export type Tangent = {
  vMaxKms: number;
  thresholdVKms: number;
  smoothingKms: number;
  rmsK: number;
  thresholdK: number;
  fitWindowKms: [number, number];
  /** a_i of the widths 6.3, 12.3 and 25.9 km/s [K]. */
  fitAmplitudesK: [number, number, number];
  fitRmsK: number;
  rKpc: number;
  vKms: number;
};

/** `rt_core::processing::Processed`. */
export type Processed = {
  /** Mean ON power per channel, before flagging. */
  rawMean: number[];
  flaggedMean: number[];
  refMean: number[];
  flaggedFraction: number;
  /** The LSR grid; `values` holds the number of ON spectra averaged at each point (0: no data). */
  velocity: Profile;
  a: number[];
  b: number[];
  /** fit(a), the bandpass baseline in ratio units; empty in files written before it existed. */
  aBaseline: number[];
  /** Baseline [K]. */
  baseline: number[];
  /** The subtracted baseline on the T_B scale less its mean outside the line window [K]; empty in older files. */
  tBBaseline: number[];
  tA: number[];
  tB: number[];
  /** T_B smoothed to `params.tangentSmoothingKms`, the profile of the tangent search [K]; empty in older files. */
  tBSmoothed: number[];
  /** Width the boxcar actually averaged, (2·⌊w/2dv⌋+1)·dv [km/s]; 0 in older files. */
  smoothingSpanKms: number;
  tSysK: number;
  tRxK: number | null;
  lineWindowKms: [number, number];
  rmsK: number;
  expectedRmsK: number;
  tangent: Tangent | null;
  /** Why `tangent` is `null`. */
  tangentNote: string | null;
};

/** The pack used for a run; `attribution` is its source credit (empty in older files). */
export type SkyInfo = { name: string; version: number; sha256: string; effectiveFwhmDeg: number; attribution: string };

export type ProcessResponse = {
  result: Processed;
  /** The ON ranges used, after the target selection. */
  onRanges: SpectrumRange[];
  /** Mean ON direction; its l is used for the tangent point. */
  direction: Direction;
  referenceDirection: Direction | null;
  beamFwhmDeg: number;
  sky: SkyInfo | null;
  /** Expected ON profile η·T_B from the data pack. */
  modelK: Profile | null;
  referenceLineK: Profile | null;
  /** The model on the result's grid on the T_B scale, model/η; `null` where no spectrum was averaged. */
  modelTBOnGrid: (number | null)[] | null;
  /** rms of T_B − model/η over the covered points inside the line window [K]; `null` without a model. */
  residualRmsK: number | null;
  warnings: string[];
};

/** Contents of an observation's `processing.json` (local only). */
export type ProcessingFile = {
  schemaVersion: number;
  appVersion: string;
  /** ISO 8601 UTC. */
  processedAt: string;
  request: ProcessRequest;
  response: ProcessResponse;
};

/**
 * `rt_core::processing::Params::default()`, pinned to the contract file by the tests on both sides.
 * R0 and V0 are the IAU values (Kerr and Lynden-Bell 1986).
 */
export const DEFAULT_PARAMS: ProcessParams = {
  maskK: 5,
  maskWindow: 61,
  baselineDegree: 1,
  lineWindowKms: null,
  eta: 0.7,
  r0Kpc: 8.5,
  v0Kms: 220,
  tangentSmoothingKms: 2.5,
};

/** Y-factor load temperatures [K]: hot load (ground or absorber) and cold sky. */
export const DEFAULT_Y_FACTOR = { tHotK: 290, tColdK: 10 };

/** Processes and saves `processing.json`; rejects with a message. */
export function processObservation(request: ProcessRequest): Promise<ProcessResponse> {
  return invoke<ProcessResponse>("process_observation", { request });
}

/** The last run of a local observation; `null` if it has none or the file is damaged. */
export function processingGet(id: string): Promise<ProcessingFile | null> {
  return invoke<ProcessingFile | null>("processing_get", { id });
}

/** `reference_suggest`: where the sky is weakest in HI near the target's elevation. */
export type ReferenceSuggestRequest = {
  /** Installed `hi-cube` data pack. */
  pack: string;
  site: Site;
  /** Time the direction must be visible at (Unix s, UTC). */
  unixS: number;
  targetElevationDeg: number;
  dishDiameterM: number;
  /** Rest frequency [Hz]; the HI line when absent. */
  restHz?: number;
};

export type ReferenceSuggestion = {
  azDeg: number;
  elDeg: number;
  lDeg: number;
  bDeg: number;
  /** ∫T_B dv of the beam-convolved profile [K km/s]. */
  wKKms: number;
  /** Optically thin column density, 1.823 × 10¹⁸ · W [cm⁻²] (Dickey and Lockman 1990). */
  nHiCm2: number;
};

/** The suggested sky reference direction; `null` when no direction qualifies. */
export function referenceSuggest(request: ReferenceSuggestRequest): Promise<ReferenceSuggestion | null> {
  return invoke<ReferenceSuggestion | null>("reference_suggest", { request });
}

export type SameReferenceRequest = {
  id: string;
  onRanges: SpectrumRange[];
  /** Narrows the ON ranges to the target selection first, as `ProcessRequest.target`. */
  target?: Direction | null;
  /** Installed `hi-cube` data pack; required. */
  pack: string | null;
  /** Length of the reference window [s]; 600 when absent. */
  durationS?: number;
};

/**
 * The default reference of a fixed (drift) recording: one window outside the ON ranges, where the pack's
 * hydrogen is weakest (the largest outside block if no block holds the whole window).
 */
export function processingSuggestSameReference(request: SameReferenceRequest): Promise<SpectrumRange[]> {
  return invoke<SpectrumRange[]>("processing_suggest_same_reference", { request });
}

/** Saves CSV text through a save dialog proposing `fileName`; the saved path, or `null` if cancelled. */
export function processingExportCsv(fileName: string, csv: string): Promise<string | null> {
  return invoke<string | null>("processing_export_csv", { fileName, csv });
}

/** One point of the rotation curve: an observation's stored tangent result. */
export type TangentPoint = {
  id: string;
  targetName: string;
  startedAt: string;
  /** Origin of the spectra; a synthetic recording is simulated, not a measurement. */
  source: SourceKind;
  /** The data pack whose sky a synthetic recording simulated; `null` for other recordings. */
  sky: PackSky | null;
  /** Mean direction of the ON spectra; its l is the one of the tangent point. */
  lDeg: number;
  bDeg: number;
  /** Terminal velocity v_t from the edge fit [km/s]. */
  vMaxKms: number;
  /** The threshold crossing, for comparison [km/s]. */
  thresholdVKms: number;
  smoothingKms: number;
  thresholdK: number;
  /** R0·sin l with the requested R0 [kpc]. */
  rKpc: number;
  /** v_t + V0·sin l with the requested V0 [km/s]. */
  vKms: number;
};

/**
 * Every local observation whose `processing.json` has a tangent result, sorted by R, with R and V for these
 * constants; damaged files, runs without a tangent and observations marked invalid are left out.
 */
export function processingTangents(r0Kpc: number, v0Kms: number): Promise<TangentPoint[]> {
  return invoke<TangentPoint[]>("processing_tangents", { r0Kpc, v0Kms });
}

/** Saves the rotation curve's CSV through a save dialog proposing `fileName`; the saved path, or `null` if cancelled. */
export function processingTangentsExportCsv(fileName: string, csv: string): Promise<string | null> {
  return invoke<string | null>("processing_tangents_export_csv", { fileName, csv });
}
