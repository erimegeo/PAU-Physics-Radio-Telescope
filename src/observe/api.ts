/**
 * TypeScript counterparts of the observation commands (`src-tauri/src/observe.rs`).
 * Command names and bodies are tested on both sides against the `src-tauri/tests/fixtures/ipc.json` contract.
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
  synthetic: SyntheticParams;
  /** How many times faster than real time to run; 1 is real time. */
  timeScale: number;
  /** Planned total integration time, seconds; `null` runs until stopped. */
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

/** Result of a recording. If `meta` is set, the observation has been written to the local folder. */
export type Outcome = { meta: ObservationMeta | null; reason: StopReason; error: string | null };

export type Status = {
  recording: { info: StartInfo; latest: Update | null } | null;
  lastOutcome: Outcome | null;
};

export type LocalObservation = { meta: ObservationMeta; sync: SyncState | null; sizeBytes: number };
export type LocalList = { observations: LocalObservation[]; unreadable: string[] };

/** Result of commands that can return field errors. Other errors are thrown as strings. */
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

/** Bytes of the spectrum file. The Rust side checks the size and digest against the metadata. */
export function observeReadSpectra(id: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("observe_read_spectra", { id });
}

export function observeDeleteLocal(id: string): Promise<void> {
  return invoke<void>("observe_delete_local", { id });
}

export function observeMarkUploaded(id: string, sync: SyncState): Promise<void> {
  return invoke<void>("observe_mark_uploaded", { id, sync });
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
