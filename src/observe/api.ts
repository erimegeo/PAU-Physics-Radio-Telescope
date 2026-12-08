/**
 * Bindings for the observation commands (`src-tauri/src/observe.rs`). Command names and request
 * bodies are checked on both sides against the contract `src-tauri/tests/fixtures/ipc.json`.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { FieldError } from "../lib/api";
import type {
  Hardware,
  ObservationMeta,
  ObservationSetup,
  RfiSummary,
  Site,
  TargetCoordinate,
  MountMode,
  SourceKind,
  SpectrumFormat,
  SyncState,
  SyntheticParams,
} from "../lib/observation";

export type Settings = { site: Site; hardware: Hardware; deviceName: string };

export type StartRequest = {
  setup: ObservationSetup;
  /** `sdr` records from an RTL-SDR (rtl_sdr) with the band, channels and integration of `synthetic`. */
  source: Exclude<SourceKind, "file">;
  synthetic: SyntheticParams;
  /** Speed relative to real time (1 = real time). */
  timeScale: number;
  /** Planned total integration time [s]; `null` runs until stopped. */
  maxDurationS: number | null;
  /** Rest frequency of the observed line [Hz]; 1 420 405 751.768 for HI. */
  restFrequencyHz: number;
};

export type StartInfo = {
  id: string;
  startedAt: string;
  format: SpectrumFormat;
  source: SourceKind;
  setup: ObservationSetup;
  timeScale: number;
  plannedSpectra: number | null;
  sizeLimitSpectra: number;
};

export type Update = {
  spectrumCount: number;
  elapsedS: number;
  bytesWritten: number;
  relativeNoise: number;
  last: number[];
  mean: number[];
  maxHold: number[];
  rfi: RfiSummary;
  /** Rows available from `observeLiveRows`; equals `spectrumCount`. */
  rows: number;
};

/** Waterfall rows from `observeLiveRows`; `values` holds `count` rows of `bins` values. */
export type RowBatch = {
  from: number;
  count: number;
  bins: number;
  values: Float32Array;
  bandPower: Float32Array;
  flagged: Uint16Array;
  burst: Uint8Array;
};

export type PointingRequest = {
  site: Site;
  mode: MountMode;
  azimuthDeg: number;
  elevationDeg: number;
  target: TargetCoordinate | null;
  /** Unix time [s]. */
  unixS: number;
};

export type PointingInfo = {
  lstDeg: number;
  current: { azDeg: number; elDeg: number; lDeg: number; bDeg: number; raDeg: number; decDeg: number };
  sunSeparationDeg: number;
  belowHorizon: boolean;
  /** `null` without a target or when the target never rises from the site. */
  transit: { unixS: number; elevationDeg: number } | null;
  lsrCorrectionKms: number;
};

export type StopReason = "requested" | "durationReached" | "sizeLimit" | "sourceError" | "writeError";

/** Outcome of a recording. If `meta` is set, the observation was written to the local folder. */
export type Outcome = { meta: ObservationMeta | null; reason: StopReason; error: string | null };

export type Status = {
  recording: { info: StartInfo; latest: Update | null } | null;
  lastOutcome: Outcome | null;
};

export type LocalObservation = { meta: ObservationMeta; sync: SyncState | null; sizeBytes: number };
export type LocalList = { observations: LocalObservation[]; unreadable: string[] };

/** Result of a command that may report field errors; other errors are thrown as strings. */
export type CommandResult<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

export const UPDATE_EVENT = "observe-update";
export const FINISHED_EVENT = "observe-finished";

async function withFieldErrors<T>(call: Promise<T>): Promise<CommandResult<T>> {
  try {
    return { ok: true, value: await call };
  } catch (error) {
    if (Array.isArray(error)) return { ok: false, errors: error as FieldError[] };
    throw error;
  }
}

export function observeSettingsGet(): Promise<Settings> {
  return invoke<Settings>("observe_settings_get");
}

export function observeSettingsSet(settings: Settings): Promise<CommandResult<void>> {
  return withFieldErrors(invoke<void>("observe_settings_set", { settings }));
}

/**
 * Saves `patch` applied to the settings as saved now, so a page writes only its own fields and never
 * puts back another page's fields from an old copy. Every settings write in the app goes through here.
 */
export async function observeSettingsUpdate(patch: (current: Settings) => Settings): Promise<CommandResult<Settings>> {
  const next = patch(await observeSettingsGet());
  const saved = await observeSettingsSet(next);
  return saved.ok ? { ok: true, value: next } : saved;
}

export function observeSyntheticDefaults(): Promise<SyntheticParams> {
  return invoke<SyntheticParams>("observe_synthetic_defaults");
}

export function observeStart(request: StartRequest): Promise<CommandResult<StartInfo>> {
  return withFieldErrors(invoke<StartInfo>("observe_start", { request }));
}

export function observeStop(): Promise<Outcome> {
  return invoke<Outcome>("observe_stop");
}

export function observeStatus(): Promise<Status> {
  return invoke<Status>("observe_status");
}

export function observeListLocal(): Promise<LocalList> {
  return invoke<LocalList>("observe_list_local");
}

/** Raw spectrum file. Size and digest are verified against the metadata on the Rust side. */
export function observeReadSpectra(id: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("observe_read_spectra", { id });
}

/** Interference mask of a local observation (`ceil(channels / 8)` bytes per spectrum, LSB first); empty if none. */
export function observeReadFlags(id: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("observe_read_flags", { id });
}

const ROW_HEADER_BYTES = 16;

/** Decodes the body of `observe_live_rows`: header, then values, band power, flagged and burst arrays. */
export function decodeRowBatch(buffer: ArrayBuffer): RowBatch {
  if (buffer.byteLength < ROW_HEADER_BYTES) throw new Error(`Row batch length ${buffer.byteLength} is shorter than its header.`);
  const view = new DataView(buffer);
  const from = Number(view.getBigUint64(0, true));
  const count = view.getUint32(8, true);
  const bins = view.getUint32(12, true);
  const expected = ROW_HEADER_BYTES + count * (bins * 4 + 4 + 2 + 1);
  if (buffer.byteLength !== expected) throw new Error(`Row batch length ${buffer.byteLength} does not match its header (${expected}).`);
  const valuesEnd = ROW_HEADER_BYTES + count * bins * 4;
  const powerEnd = valuesEnd + count * 4;
  const flaggedEnd = powerEnd + count * 2;
  return {
    from,
    count,
    bins,
    values: new Float32Array(buffer, ROW_HEADER_BYTES, count * bins),
    bandPower: new Float32Array(buffer, valuesEnd, count),
    flagged: new Uint16Array(buffer, powerEnd, count),
    burst: new Uint8Array(buffer, flaggedEnd, count),
  };
}

/** Rows of the running or last recording from index `from` on; `null` before the first recording since launch. */
export async function observeLiveRows(from: number): Promise<RowBatch | null> {
  const buffer = await invoke<ArrayBuffer>("observe_live_rows", { from });
  return buffer.byteLength === 0 ? null : decodeRowBatch(buffer);
}

/** Pointing summary computed in Rust: LST, current direction, Sun separation, transit, LSR correction. */
export function astroPointing(request: PointingRequest): Promise<CommandResult<PointingInfo>> {
  return withFieldErrors(invoke<PointingInfo>("astro_pointing", { request }));
}

export function observeDeleteLocal(id: string): Promise<void> {
  return invoke<void>("observe_delete_local", { id });
}

export function observeMarkUploaded(id: string, sync: SyncState): Promise<void> {
  return invoke<void>("observe_mark_uploaded", { id, sync });
}

/**
 * Stores a downloaded observation. The spectra travel as the raw request body; `meta` and `sync`
 * go in the `x-import` header, percent-encoded because header values are limited to ASCII.
 */
export function observeImport(meta: ObservationMeta, sync: SyncState, bytes: ArrayBuffer): Promise<LocalObservation> {
  return invoke<LocalObservation>("observe_import", bytes, {
    headers: { "x-import": encodeURIComponent(JSON.stringify({ meta, sync })) },
  });
}

/** Replaces the target name and notes of a local observation; returns the updated metadata. */
export function observeUpdateText(id: string, targetName: string, notes: string): Promise<ObservationMeta> {
  return invoke<ObservationMeta>("observe_update_text", { id, targetName, notes });
}

export function observeClearUploaded(id: string): Promise<void> {
  return invoke<void>("observe_clear_uploaded", { id });
}

export function onObserveUpdate(handler: (update: Update) => void): Promise<UnlistenFn> {
  return listen<Update>(UPDATE_EVENT, (event) => handler(event.payload));
}

export function onObserveFinished(handler: (outcome: Outcome) => void): Promise<UnlistenFn> {
  return listen<Outcome>(FINISHED_EVENT, (event) => handler(event.payload));
}
