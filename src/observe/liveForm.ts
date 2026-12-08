/**
 * Form of the live observation screen: the text of every field, its defaults, and the start
 * request built from it. Numbers are parsed here; ranges are checked on the Rust side, whose field
 * errors map back onto the form keys.
 */

import type { FieldError } from "../lib/api";
import { formatInput, parseNumber } from "../lib/format";
import {
  DEFAULT_APERTURE_EFFICIENCY,
  DEFAULT_F_OVER_D,
  DEFAULT_MAIN_BEAM_EFFICIENCY,
  DEFAULT_SURFACE_RMS_MM,
  HI_REST_HZ,
  type Pointing,
  type RfiInjection,
  type SyntheticParams,
  type TargetFrame,
} from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import type { Settings, StartRequest } from "./api";

export type FormKey =
  | "source"
  | "frequency"
  | "sampleRate"
  | "channels"
  | "integration"
  | "gain"
  | "timeScale"
  | "durationMin"
  | "restFrequency"
  | "targetName"
  | "mode"
  | "azimuth"
  | "elevation"
  | "targetFrame"
  | "targetLon"
  | "targetLat"
  | "notes"
  | "latitude"
  | "longitude"
  | "height"
  | "dish"
  | "dishDiameter"
  | "feed"
  | "lna"
  | "sdr"
  | "deviceName"
  | "systemTemperature"
  | "rfi"
  | "carrierOffset"
  | "carrierK"
  | "burstsPerMinute"
  | "burstDuration"
  | "burstWidth"
  | "burstK"
  | "sky"
  | "eta"
  | "reference";

export type LiveForm = Record<FormKey, string>;
export type FormErrors = Partial<Record<FormKey, string>>;

export const NUMBER_MESSAGE = "Enter a number (for example 45 or 0.5).";

/** Frequency in MHz as form text, without floating-point residue: 1420405751.768 Hz → "1420.405751768". */
export function megahertzText(hz: number): string {
  return formatInput(Number((hz / 1e6).toPrecision(13)));
}

/** The HI line, the default rest frequency. */
export const HI_REST_MHZ = megahertzText(HI_REST_HZ);

/** Fields edited in the toolbar, with the names used when their errors are listed above the plots. */
export const TOOLBAR_FIELDS: Partial<Record<FormKey, string>> = {
  source: "Source",
  frequency: "Center frequency",
  integration: "Integration",
  gain: "Gain",
  timeScale: "Speed",
};

/** Form field for each field name in errors from the Rust side. */
const SERVER_FIELDS: Record<string, FormKey> = {
  targetName: "targetName",
  notes: "notes",
  "pointing.azimuthDeg": "azimuth",
  "pointing.elevationDeg": "elevation",
  "pointing.target": "targetLon",
  "pointing.target.lonDeg": "targetLon",
  "pointing.target.latDeg": "targetLat",
  source: "source",
  "synthetic.centerFrequencyHz": "frequency",
  "synthetic.sampleRateHz": "sampleRate",
  "synthetic.integrationS": "integration",
  "synthetic.channels": "channels",
  "synthetic.systemTemperatureK": "systemTemperature",
  "synthetic.rfi": "rfi",
  "synthetic.sky": "sky",
  maxDurationS: "durationMin",
  timeScale: "timeScale",
  restFrequencyHz: "restFrequency",
  "site.latitudeDeg": "latitude",
  "site.longitudeDeg": "longitude",
  "site.heightM": "height",
  "hardware.dish": "dish",
  "hardware.dishDiameterM": "dishDiameter",
  "hardware.feed": "feed",
  "hardware.lna": "lna",
  "hardware.sdr": "sdr",
  "hardware.gain": "gain",
  deviceName: "deviceName",
};

/** Field errors from `observe_start` on the form; errors of fields not on the form are returned as text. */
export function mapServerErrors(errors: FieldError[]): { fields: FormErrors; other: string[] } {
  const fields: FormErrors = {};
  const other: string[] = [];
  for (const error of errors) {
    const key = SERVER_FIELDS[error.field];
    if (key) fields[key] ??= error.message;
    else other.push(error.message);
  }
  return { fields, other };
}

/** A fresh form: band and model from the synthetic defaults, site and hardware from the saved settings. */
export function initialForm(settings: Settings, defaults: SyntheticParams): LiveForm {
  return {
    source: "synthetic",
    frequency: megahertzText(defaults.centerFrequencyHz),
    sampleRate: megahertzText(defaults.sampleRateHz),
    channels: String(defaults.channels),
    integration: formatInput(defaults.integrationS),
    gain: settings.hardware.gain,
    timeScale: "1",
    durationMin: "5",
    restFrequency: HI_REST_MHZ,
    targetName: "",
    mode: "fixed",
    azimuth: "180",
    elevation: "45",
    targetFrame: "galactic",
    targetLon: "",
    targetLat: "",
    notes: "",
    latitude: formatInput(settings.site.latitudeDeg),
    longitude: formatInput(settings.site.longitudeDeg),
    height: formatInput(settings.site.heightM),
    dish: settings.hardware.dish,
    dishDiameter: formatInput(settings.hardware.dishDiameterM),
    feed: settings.hardware.feed,
    lna: settings.hardware.lna,
    sdr: settings.hardware.sdr,
    deviceName: settings.deviceName,
    systemTemperature: formatInput(defaults.systemTemperatureK),
    // Example interference, used only when switched on.
    rfi: "off",
    carrierOffset: "300",
    carrierK: "2",
    burstsPerMinute: "6",
    burstDuration: "0.3",
    burstWidth: "100",
    burstK: "10",
    sky: "",
    // Assumed team value, not measured.
    eta: "0.7",
    // "on" when the user marks it, "tracked" when set by tracking a suggested reference (see `withField`).
    reference: "off",
  };
}

/** Form value of the sky choice: the pack and the exact file, so a changed pack is not chosen silently. */
export function skyChoice(pack: InstalledPack): string {
  return `${pack.name}@${pack.sha256}`;
}

/** The installed HI cube the form chose; `undefined` for the built-in components or a pack that is gone or changed. */
export function chosenPack(form: LiveForm, packs: InstalledPack[]): InstalledPack | undefined {
  return form.sky ? packs.find((pack) => pack.kind === "hi-cube" && skyChoice(pack) === form.sky) : undefined;
}

/** The source note's description of the line, e.g. "HI from the hi4pi-sky v1 data pack (HI4PI Collaboration 2016), η = 0.7". */
export function skyNote(pack: InstalledPack, eta: string): string {
  return `HI from the ${pack.name} v${pack.version} data pack (${pack.header.source.attribution.split(";")[0]}), η = ${eta.trim()}`;
}

/** The form set to track a suggested reference direction (galactic) and flagged as a reference recording. */
export function withReference(form: LiveForm, direction: { lDeg: number; bDeg: number }): LiveForm {
  return {
    ...form,
    mode: "tracking",
    targetFrame: "galactic",
    targetLon: formatInput(Math.round(direction.lDeg * 100) / 100),
    targetLat: formatInput(Math.round(direction.bDeg * 100) / 100),
    reference: "tracked",
  };
}

/** Fields that set where the dish points. */
const DIRECTION_KEYS: FormKey[] = ["mode", "azimuth", "elevation", "targetFrame", "targetLon", "targetLat"];

/**
 * The form with `key` set to `value`. The flag set by tracking a suggested reference belongs to that direction, so
 * a new direction drops it; a flag the user set stays.
 */
export function withField(form: LiveForm, key: FormKey, value: string): LiveForm {
  const moved = form.reference === "tracked" && DIRECTION_KEYS.includes(key) && form[key] !== value;
  return { ...form, [key]: value, ...(moved && { reference: "off" }) };
}

/** Warning for a synthetic sky that has no line because the tracked target is below the horizon; `null` when there is none. */
export function belowHorizonWarning(form: LiveForm, pack: InstalledPack | undefined, belowHorizon: boolean): string | null {
  return form.source === "synthetic" && form.mode === "tracking" && pack && belowHorizon
    ? "The target is below the horizon: the synthetic sky has no HI line now."
    : null;
}

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * Start request from the form. `tracking` is the target's azimuth and elevation now (from the
 * pointing helper); a tracking recording stores it as its starting direction.
 */
export function buildRequest(
  form: LiveForm,
  synthetic: SyntheticParams,
  tracking: { azimuthDeg: number; elevationDeg: number } | null,
  packs: InstalledPack[] = [],
): { request: StartRequest | null; errors: FormErrors } {
  const errors: FormErrors = {};
  const number = (key: FormKey): number => {
    const value = parseNumber(form[key]);
    if (value === null) errors[key] = NUMBER_MESSAGE;
    return value ?? 0;
  };
  const optional = (key: FormKey): number | null => (form[key].trim() === "" ? null : number(key));

  const sdr = form.source === "sdr";
  const centerMhz = number("frequency");
  const sampleRateMhz = number("sampleRate");
  const integrationS = number("integration");
  const restMhz = number("restFrequency");
  const site = { latitudeDeg: number("latitude"), longitudeDeg: number("longitude"), heightM: number("height") };
  const dishDiameterM = number("dishDiameter");
  const minutes = optional("durationMin");

  let pointing: Pointing;
  if (form.mode === "tracking") {
    const target = { frame: form.targetFrame as TargetFrame, lonDeg: number("targetLon"), latDeg: number("targetLat") };
    if (!errors.targetLon && !errors.targetLat) {
      if (!tracking) errors.targetLon = "Waiting for the target position; try again in a moment.";
      else if (tracking.elevationDeg < 0) errors.targetLon = "The target is below the horizon now; tracking cannot start.";
    }
    const round = (value: number) => Math.round(value * 100) / 100;
    pointing = {
      mode: "tracking",
      azimuthDeg: round(tracking?.azimuthDeg ?? 0) % 360,
      elevationDeg: round(tracking?.elevationDeg ?? 0),
      target,
    };
  } else {
    pointing = { mode: "fixed", azimuthDeg: number("azimuth"), elevationDeg: number("elevation"), target: null };
  }

  let rfi: RfiInjection | null = null;
  if (!sdr && form.rfi === "on") {
    const offsetKhz = optional("carrierOffset");
    rfi = {
      carrierOffsetHz: offsetKhz === null ? null : offsetKhz * 1e3,
      carrierK: number("carrierK"),
      burstsPerMinute: number("burstsPerMinute"),
      burstDurationS: number("burstDuration"),
      burstWidthHz: number("burstWidth") * 1e3,
      burstK: number("burstK"),
    };
  }
  const pack = sdr ? undefined : chosenPack(form, packs);
  let eta = 0;
  if (pack) {
    eta = number("eta");
    if (!errors.eta && !(eta > 0 && eta <= 1)) errors.eta = "Efficiency must be greater than 0 and at most 1.";
  }
  const systemTemperatureK = sdr ? synthetic.systemTemperatureK : number("systemTemperature");

  if (Object.keys(errors).length > 0) return { request: null, errors };

  return {
    errors,
    request: {
      setup: {
        targetName: form.targetName.trim(),
        notes: form.notes.trim(),
        site,
        pointing,
        hardware: {
          dish: form.dish.trim(),
          dishDiameterM,
          // shortcut: the form has no dish-spec fields yet, the Dish page will supply them.
          fOverD: DEFAULT_F_OVER_D,
          surfaceRmsMm: DEFAULT_SURFACE_RMS_MM,
          apertureEfficiency: DEFAULT_APERTURE_EFFICIENCY,
          mainBeamEfficiency: DEFAULT_MAIN_BEAM_EFFICIENCY,
          feed: form.feed.trim(),
          lna: form.lna.trim(),
          sdr: form.sdr.trim(),
          gain: form.gain.trim(),
        },
        deviceName: form.deviceName.trim(),
        reference: form.reference !== "off",
      },
      source: sdr ? "sdr" : "synthetic",
      synthetic: {
        ...synthetic,
        centerFrequencyHz: Math.round(centerMhz * 1e6),
        sampleRateHz: Math.round(sampleRateMhz * 1e6),
        channels: Number(form.channels),
        integrationS,
        systemTemperatureK,
        seed: randomSeed(),
        rfi,
        ...(pack && { sky: { name: pack.name, version: pack.version, sha256: pack.sha256, eta } }),
      },
      timeScale: sdr ? 1 : Number(form.timeScale),
      maxDurationS: minutes === null ? null : minutes * 60,
      restFrequencyHz: restMhz * 1e6,
    },
  };
}
