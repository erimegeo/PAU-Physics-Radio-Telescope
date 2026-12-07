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
  Site,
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
