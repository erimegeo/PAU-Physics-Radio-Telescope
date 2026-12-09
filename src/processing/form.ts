/**
 * Form of the processing screen: the text of every inspector field and the ranges drawn on the
 * waterfall, its defaults, the form restored from a stored request, and the request built from it.
 * Numbers are parsed here; the pipeline checks the rest and its messages are placed by `errorStep`.
 */

import { formatInput, parseNumber } from "../lib/format";
import type { MountMode } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import { recommendPack } from "../packs/suitability";
import { DEFAULT_PARAMS, DEFAULT_Y_FACTOR, type CalibrationRequest, type ProcessRequest, type ReferenceRequest, type SpectrumRange } from "./api";

export type ReferenceKind = "" | "sky" | "load" | "same";
export type CalibrationKind = "manual" | "yFactor" | "fit";
export type ConstantsPreset = "iau" | "reid";

export type ProcessingForm = {
  /** Target (l, b) of a fixed (drift) recording; both empty for none. */
  targetL: string;
  targetB: string;
  onRanges: SpectrumRange[];
  /** "" until a reference is chosen. */
  referenceKind: ReferenceKind;
  /** The other recording of a sky or load reference. */
  referenceId: string;
  /** Its spectra as text ("0–300, 400–600"); empty for the whole recording. */
  referenceRanges: string;
  /** Reference ranges of the ON recording, drawn on the waterfall. */
  sameRanges: SpectrumRange[];
  /** System temperature on the load [K]; empty to derive it from the calibration. */
  loadTSys: string;
  maskK: string;
  maskWindow: string;
  calibration: CalibrationKind;
  tSys: string;
  hotId: string;
  hotRanges: string;
  coldId: string;
  coldRanges: string;
  tHot: string;
  tCold: string;
  /** Installed `hi-cube` pack name; empty for none. */
  pack: string;
  eta: string;
  baselineDegree: string;
  lineWindow: "auto" | "manual";
  vMin: string;
  vMax: string;
  constants: ConstantsPreset;
  smoothing: string;
};

export type FormKey = keyof ProcessingForm;
export type FormErrors = Partial<Record<FormKey, string>>;

/** The inspector's steps, in order; each field and each pipeline message belongs to one. */
export type Step = "target" | "flagging" | "calibration" | "sky" | "baseline" | "tangent";

export const FIELD_STEP: Record<FormKey, Step> = {
  targetL: "target",
  targetB: "target",
  onRanges: "target",
  referenceKind: "target",
  referenceId: "target",
  referenceRanges: "target",
  sameRanges: "target",
  loadTSys: "target",
  maskK: "flagging",
  maskWindow: "flagging",
  calibration: "calibration",
  tSys: "calibration",
  hotId: "calibration",
  hotRanges: "calibration",
  coldId: "calibration",
  coldRanges: "calibration",
  tHot: "calibration",
  tCold: "calibration",
  pack: "sky",
  eta: "sky",
  baselineDegree: "baseline",
  lineWindow: "baseline",
  vMin: "baseline",
  vMax: "baseline",
  constants: "tangent",
  smoothing: "tangent",
};

/**
 * Galactocentric distance and circular speed of the Sun. IAU is the default: the published HI rotation curve
 * drawn for comparison was derived with it. `label` is the select's text, `name` the short one of the rotation
 * curve's model, `source` the reference.
 */
export const CONSTANTS: Record<ConstantsPreset, { r0Kpc: number; v0Kms: number; label: string; name: string; source: string }> = {
  iau: {
    r0Kpc: DEFAULT_PARAMS.r0Kpc,
    v0Kms: DEFAULT_PARAMS.v0Kms,
    label: "IAU: 8.5 kpc, 220 km/s (Kerr and Lynden-Bell 1986)",
    name: "IAU",
    source: "IAU values of Kerr and Lynden-Bell 1986, MNRAS 221, 1023",
  },
  reid: { r0Kpc: 8.15, v0Kms: 236, label: "Reid et al. 2019: 8.15 kpc, 236 km/s", name: "Reid et al. 2019", source: "Reid et al. 2019, ApJ 885, 131" },
};

export const NUMBER_MESSAGE = "Enter a number (for example 45 or 0.5).";

/** The pack of a new form: the installed pack recommended for the recording's dish, else none. */
export function defaultPack(packs: InstalledPack[], diameterM: number): string {
  return recommendPack(packs, diameterM)?.pack.name ?? "";
}

/** Defaults for a recording of `spectrumCount` spectra: the whole file as ON and no reference yet. */
export function initialForm(spectrumCount: number, pack: string, eta: number = DEFAULT_PARAMS.eta): ProcessingForm {
  return {
    targetL: "",
    targetB: "",
    onRanges: [[0, spectrumCount]],
    referenceKind: "",
    referenceId: "",
    referenceRanges: "",
    sameRanges: [],
    loadTSys: "",
    maskK: formatInput(DEFAULT_PARAMS.maskK),
    maskWindow: formatInput(DEFAULT_PARAMS.maskWindow),
    calibration: pack ? "fit" : "manual",
    tSys: "",
    hotId: "",
    hotRanges: "",
    coldId: "",
    coldRanges: "",
    tHot: formatInput(DEFAULT_Y_FACTOR.tHotK),
    tCold: formatInput(DEFAULT_Y_FACTOR.tColdK),
    pack,
    eta: formatInput(eta),
    baselineDegree: formatInput(DEFAULT_PARAMS.baselineDegree),
    lineWindow: pack ? "auto" : "manual",
    vMin: "",
    vMax: "",
    constants: "iau",
    smoothing: formatInput(DEFAULT_PARAMS.tangentSmoothingKms),
  };
}

/** Spectrum ranges as text, "0–300, 400–600"; empty when they are the whole recording of `n` spectra. */
export function formatRanges(ranges: SpectrumRange[], n: number | undefined): string {
  if (ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === n) return "";
  return ranges.map(([from, to]) => `${from}–${to}`).join(", ");
}

/**
 * Parses "0–300, 400–600" (hyphen or en dash, end excluded) for a recording of `n` spectra; empty text is
 * the whole recording. Ranges come back sorted; overlapping or out-of-range ones are an error.
 */
export function parseRanges(text: string, n: number): { ranges: SpectrumRange[] } | { error: string } {
  if (text.trim() === "") return { ranges: [[0, n]] };
  const ranges: SpectrumRange[] = [];
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*[-–]\s*(\d+)\s*$/.exec(part);
    if (!match) return { error: "Write the spectra as from–to, for example 0–300, 400–600." };
    const [from, to] = [Number(match[1]), Number(match[2])];
    if (from >= to || to > n) return { error: `Each range needs from < to ≤ ${n} (the recording's spectra).` };
    ranges.push([from, to]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i][0] < ranges[i - 1][1]) return { error: "The ranges overlap; select each spectrum once." };
  }
  return { ranges };
}

/** The form of a stored request, so a saved run reopens with its settings. */
export function formFromRequest(request: ProcessRequest, count: (id: string) => number | undefined): ProcessingForm {
  const { params, reference, calibration } = request;
  const form = initialForm(0, request.pack ?? "");
  const other = reference.kind === "same" ? null : reference;
  return {
    ...form,
    targetL: request.target ? formatInput(request.target.lDeg) : "",
    targetB: request.target ? formatInput(request.target.bDeg) : "",
    onRanges: request.onRanges,
    referenceKind: reference.kind,
    referenceId: other?.id ?? "",
    referenceRanges: other ? formatRanges(other.ranges, count(other.id)) : "",
    sameRanges: reference.kind === "same" ? reference.ranges : [],
    loadTSys: reference.kind === "load" && reference.tSysLoadK !== null ? formatInput(reference.tSysLoadK) : "",
    maskK: formatInput(params.maskK),
    maskWindow: formatInput(params.maskWindow),
    calibration: calibration.kind,
    tSys: calibration.kind === "manual" ? formatInput(calibration.tSysK) : "",
    ...(calibration.kind === "yFactor" && {
      hotId: calibration.hot.id,
      hotRanges: formatRanges(calibration.hot.ranges, count(calibration.hot.id)),
      coldId: calibration.cold.id,
      coldRanges: formatRanges(calibration.cold.ranges, count(calibration.cold.id)),
      tHot: formatInput(calibration.tHotK),
      tCold: formatInput(calibration.tColdK),
    }),
    eta: formatInput(params.eta),
    baselineDegree: formatInput(params.baselineDegree),
    lineWindow: params.lineWindowKms ? "manual" : "auto",
    vMin: params.lineWindowKms ? formatInput(params.lineWindowKms[0]) : "",
    vMax: params.lineWindowKms ? formatInput(params.lineWindowKms[1]) : "",
    constants: params.r0Kpc === CONSTANTS.reid.r0Kpc && params.v0Kms === CONSTANTS.reid.v0Kms ? "reid" : "iau",
    smoothing: formatInput(params.tangentSmoothingKms),
  };
}

/** A target (l, b) is entered; it applies to fixed (drift) recordings only. */
export function hasTarget(form: ProcessingForm, mode: MountMode): boolean {
  return mode === "fixed" && (form.targetL.trim() !== "" || form.targetB.trim() !== "");
}

/** The entered target, or `null` when there is none or it does not parse. */
export function targetOf(form: ProcessingForm, mode: MountMode): ProcessRequest["target"] {
  const [lDeg, bDeg] = [parseNumber(form.targetL), parseNumber(form.targetB)];
  return hasTarget(form, mode) && lDeg !== null && bDeg !== null && Math.abs(bDeg) <= 90 ? { lDeg, bDeg } : null;
}

/** What `buildRequest` needs besides the form. */
export type RequestContext = {
  id: string;
  mode: MountMode;
  /** Spectra of a local recording; `undefined` when it is not on this computer. */
  count: (id: string) => number | undefined;
};

/** The request for the current form, or the errors keeping it from being sent (`referenceKind` until a reference is chosen). */
export function buildRequest(form: ProcessingForm, context: RequestContext): { request: ProcessRequest | null; errors: FormErrors } {
  const errors: FormErrors = {};
  const number = (key: FormKey, check: (value: number) => boolean, message: string, optional = false): number | null => {
    const text = String(form[key]);
    if (optional && text.trim() === "") return null;
    const value = parseNumber(text);
    if (value === null) errors[key] = NUMBER_MESSAGE;
    else if (!check(value)) errors[key] = message;
    return value;
  };
  const ranges = (idKey: FormKey, rangesKey: FormKey, what: string): { id: string; ranges: SpectrumRange[] } | null => {
    const id = String(form[idKey]);
    const n = id ? context.count(id) : undefined;
    if (n === undefined) {
      errors[idKey] = `Choose the ${what} recording.`;
      return null;
    }
    const parsed = parseRanges(String(form[rangesKey]), n);
    if ("error" in parsed) {
      errors[rangesKey] = parsed.error;
      return null;
    }
    return { id, ranges: parsed.ranges };
  };

  let target: ProcessRequest["target"] = null;
  if (hasTarget(form, context.mode)) {
    const lDeg = number("targetL", Number.isFinite, NUMBER_MESSAGE);
    const bDeg = number("targetB", (b) => Math.abs(b) <= 90, "b must be between −90° and 90°.");
    if (lDeg !== null && bDeg !== null) target = { lDeg, bDeg };
  }
  if (form.onRanges.length === 0) errors.onRanges = "Add an ON range on the waterfall.";

  let reference: ReferenceRequest | null = null;
  if (form.referenceKind === "") {
    errors.referenceKind = "Choose a reference.";
  } else if (form.referenceKind === "same") {
    if (form.sameRanges.length === 0) errors.sameRanges = "Add a reference range on the waterfall.";
    else reference = { kind: "same", ranges: form.sameRanges };
  } else {
    const what = form.referenceKind === "sky" ? "sky reference" : "load";
    const selection = ranges("referenceId", "referenceRanges", what);
    // The fit finds the scale on the load itself; a typed value would not be used.
    const usesLoadTSys = form.referenceKind === "load" && form.calibration !== "fit";
    const tSysLoadK = usesLoadTSys ? number("loadTSys", (t) => t > 0, "Enter a temperature above 0 K.", true) : null;
    if (selection && form.referenceKind === "sky") reference = { kind: "sky", ...selection };
    if (selection && form.referenceKind === "load" && !errors.loadTSys) reference = { kind: "load", ...selection, tSysLoadK };
  }

  const maskK = number("maskK", (k) => k > 0, "Enter a threshold above 0.");
  const maskWindow = number("maskWindow", (w) => Number.isInteger(w) && w > 0 && w % 2 === 1, "Enter an odd whole number of spectra.");

  let calibration: CalibrationRequest | null = null;
  if (form.calibration === "manual") {
    const tSysK = number("tSys", (t) => t > 0, "Enter a temperature above 0 K.");
    if (tSysK !== null && !errors.tSys) calibration = { kind: "manual", tSysK };
  } else if (form.calibration === "yFactor") {
    const hot = ranges("hotId", "hotRanges", "hot load");
    const cold = ranges("coldId", "coldRanges", "cold sky");
    const tHotK = number("tHot", (t) => t > 0, "Enter a temperature above 0 K.");
    const tColdK = number("tCold", (t) => t >= 0, "Enter a temperature of 0 K or more.");
    if (hot && cold && tHotK !== null && tColdK !== null) calibration = { kind: "yFactor", hot, cold, tHotK, tColdK };
  } else if (form.pack === "") {
    errors.calibration = "Fitting to the sky model needs a data pack; choose one in Sky model.";
  } else {
    calibration = { kind: "fit" };
  }

  const eta = number("eta", (e) => e > 0 && e <= 1, "Enter a value above 0 and at most 1.");
  const degree = number("baselineDegree", (d) => Number.isInteger(d) && d >= 0 && d <= 3, "Choose a degree from 0 to 3.");
  let lineWindowKms: [number, number] | null = null;
  if (form.lineWindow === "manual") {
    const vMin = number("vMin", Number.isFinite, NUMBER_MESSAGE);
    const vMax = number("vMax", Number.isFinite, NUMBER_MESSAGE);
    if (vMin !== null && vMax !== null && vMin >= vMax) errors.vMax = "The upper edge must be above the lower edge.";
    if (vMin !== null && vMax !== null) lineWindowKms = [vMin, vMax];
  } else if (form.pack === "") {
    errors.lineWindow = "Without a data pack, enter the line window by hand.";
  }
  const smoothing = number("smoothing", (w) => w >= 0, "Enter 0 or more km/s.");

  if (Object.keys(errors).length > 0 || !reference || !calibration) return { request: null, errors };
  const { r0Kpc, v0Kms } = CONSTANTS[form.constants];
  return {
    request: {
      id: context.id,
      onRanges: form.onRanges,
      target,
      reference,
      calibration,
      pack: form.pack || null,
      params: {
        maskK: maskK as number,
        maskWindow: maskWindow as number,
        baselineDegree: degree as number,
        lineWindowKms,
        eta: eta as number,
        r0Kpc,
        v0Kms,
        tangentSmoothingKms: smoothing as number,
      },
    },
    errors,
  };
}

/** Words of the pipeline's messages, checked in order, and the step each belongs to. */
const MESSAGE_STEPS: [RegExp, Step][] = [
  [/hot|cold|Y factor|calibration|system temperature|Fitting/i, "calibration"],
  [/line window|baseline/i, "baseline"],
  [/tangent|R0|Galactic longitude/i, "tangent"],
  [/η|efficiency|data pack/i, "sky"],
  [/flag|mask/i, "flagging"],
  [/reference|\bON\b|target|selection|recording/i, "target"],
];

/** The inspector step a message of `process_observation` concerns; `null` for the top of the inspector. */
export function errorStep(message: string): Step | null {
  return MESSAGE_STEPS.find(([pattern]) => pattern.test(message))?.[1] ?? null;
}
