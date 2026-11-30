/**
 * State of the running recording. The recording runs on its own thread on the Rust side; this module listens
 * to events and keeps the state across pages. After switching pages and coming back, the recording shows where it left off.
 */

import { useSyncExternalStore } from "react";
import { describeError } from "../auth/messages";
import type { FieldError } from "../lib/api";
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

export type RecorderState = {
  /** Has the first status query finished? */
  ready: boolean;
  recording: { info: StartInfo; latest: Update | null } | null;
  lastOutcome: Outcome | null;
  /** Increases with every finished recording; watched to refresh the local list. */
  finishedCount: number;
};

let state: RecorderState = { ready: false, recording: null, lastOutcome: null, finishedCount: 0 };
const listeners = new Set<() => void>();
let listening: Promise<unknown> | null = null;
let initialization: Promise<void> | null = null;

function publish(next: RecorderState) {
  state = next;
  for (const listener of listeners) listener();
}

function finish(outcome: Outcome) {
  // The finish arrives both as the `observe_stop` response and as an event; the second does not increase the counter again.
  const alreadyCounted = state.recording === null && state.lastOutcome !== null;
  publish({
    ...state,
    recording: null,
    lastOutcome: outcome,
    finishedCount: alreadyCounted ? state.finishedCount : state.finishedCount + 1,
  });
}

/** Starts listening to events and fetches the state of any running recording. Safe to call more than once. */
export function initRecorder(): Promise<void> {
  initialization ??= (async () => {
    // Listeners register once; if the status query fails, the next call tries again.
    listening ??= Promise.all([
      onObserveUpdate((update) => {
        if (state.recording) publish({ ...state, recording: { ...state.recording, latest: update } });
      }),
      onObserveFinished(finish),
    ]);
    await listening;
    const status = await observeStatus();
    publish({ ...state, ready: true, recording: status.recording, lastOutcome: status.lastOutcome });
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
  const result = await observeStart(request);
  if (!result.ok) return result.errors;
  publish({ ...state, recording: { info: result.value, latest: null }, lastOutcome: null });
  return null;
}

export async function stopRecording(): Promise<string | null> {
  try {
    finish(await observeStop());
    return null;
  } catch (error) {
    // The recording may have just finished on its own; the current state is read from the Rust side.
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
