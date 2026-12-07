/**
 * State of the current recording. The recording runs on a separate thread on the Rust side; this
 * module subscribes to its events and keeps the state across page changes.
 */

import { useSyncExternalStore } from "react";
import { describeError } from "../auth/messages";
import type { FieldError } from "../lib/api";
import { HI_REST_HZ } from "../lib/observation";
import {
  observeStart,
  observeStatus,
  observeStop,
  onObserveFinished,
  onObserveUpdate,
  type Outcome,
  type StartInfo,
  type StartRequest,
  type Update,
} from "./api";

export type LiveRecording = {
  info: StartInfo;
  latest: Update | null;
  restFrequencyHz: number;
  /** Spectra saved, known once the recording has ended (`null` before, or when nothing was saved). */
  savedSpectra: number | null;
};

export type RecorderState = {
  /** True once the first status query has completed. */
  ready: boolean;
  recording: LiveRecording | null;
  /** The running recording or, once it has ended, the last one; the live plots show it until the next start. */
  lastRecording: LiveRecording | null;
  lastOutcome: Outcome | null;
  /** Number of completed recordings; observed to refresh the local list. */
  finishedCount: number;
};

let state: RecorderState = { ready: false, recording: null, lastRecording: null, lastOutcome: null, finishedCount: 0 };
const listeners = new Set<() => void>();
let listening: Promise<unknown> | null = null;
let initialization: Promise<void> | null = null;
/** True while `observe_start` runs: an update then belongs to the new session, not to the last recording. */
let starting = false;

function publish(next: RecorderState) {
  state = next;
  for (const listener of listeners) listener();
}

function finish(outcome: Outcome) {
  // Completion is reported twice (the `observe_stop` response and an event); only the first is counted.
  const alreadyCounted = state.recording === null && state.lastOutcome !== null;
  const last = state.lastRecording;
  publish({
    ...state,
    recording: null,
    lastRecording: last && outcome.meta?.id === last.info.id ? { ...last, savedSpectra: outcome.meta.spectrumCount } : last,
    lastOutcome: outcome,
    finishedCount: alreadyCounted ? state.finishedCount : state.finishedCount + 1,
  });
}

/** Subscribes to recording events and queries the state of a running recording. Repeated calls share one initialization. */
export function initRecorder(): Promise<void> {
  initialization ??= (async () => {
    // Listeners are registered once; a failed status query is retried on the next call.
    listening ??= Promise.all([
      onObserveUpdate((update) => {
        if (state.recording) {
          const recording = { ...state.recording, latest: update };
          publish({ ...state, recording, lastRecording: recording });
        } else if (state.lastRecording && !starting) {
          // The final update can arrive after the stop response; it still belongs to the last recording.
          publish({ ...state, lastRecording: { ...state.lastRecording, latest: update } });
        }
      }),
      onObserveFinished(finish),
    ]);
    await listening;
    const status = await observeStatus();
    // shortcut: the status does not carry the rest frequency, so a recording found here (after a page reload) assumes HI;
    // add it to StartInfo when the IPC contract next changes.
    const recording = status.recording ? { ...status.recording, restFrequencyHz: HI_REST_HZ, savedSpectra: null } : null;
    publish({ ...state, ready: true, recording, lastRecording: recording ?? state.lastRecording, lastOutcome: status.lastOutcome });
  })().catch((error: unknown) => {
    initialization = null;
    throw error;
  });
  return initialization;
}

export function useRecorder(): RecorderState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
}

/** Starts a recording. Returns field errors; throws on any other error. */
export async function startRecording(request: StartRequest): Promise<FieldError[] | null> {
  starting = true;
  try {
    const result = await observeStart(request);
    if (!result.ok) return result.errors;
    const recording = { info: result.value, latest: null, restFrequencyHz: request.restFrequencyHz, savedSpectra: null };
    publish({ ...state, recording, lastRecording: recording, lastOutcome: null });
    return null;
  } finally {
    starting = false;
  }
}

export async function stopRecording(): Promise<string | null> {
  try {
    finish(await observeStop());
    return null;
  } catch (error) {
    // The recording may have ended by itself in the meantime, so the state is re-read from the Rust side.
    const status = await observeStatus().catch(() => null);
    if (status && !status.recording && status.lastOutcome) {
      finish(status.lastOutcome);
      return null;
    }
    return describeError(error);
  }
}

export function dismissOutcome() {
  publish({ ...state, lastOutcome: null });
}
