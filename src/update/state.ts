/** Update state machine. Pure: the hook feeds it events and performs the effects. */

export type Phase = "idle" | "checking" | "available" | "downloading" | "installed" | "error";

export type UpdateState = {
  phase: Phase;
  /** Version offered by the last successful check. */
  version: string | null;
  /** Whether the update dialog is shown. */
  open: boolean;
  /** Version the user postponed with "Later"; suppresses the automatic open for that version only. */
  dismissedVersion: string | null;
  /** An observation is recording; install is blocked. */
  recording: boolean;
  received: number;
  total: number | null;
  error: string | null;
};

export type UpdateEvent =
  | { type: "check_started"; manual: boolean }
  | { type: "check_finished"; version: string | null; manual: boolean }
  | { type: "check_failed"; message: string; manual: boolean }
  | { type: "open" }
  | { type: "dismiss" }
  | { type: "recording_changed"; recording: boolean }
  /** Refused (state unchanged) unless `canInstall`; prefer `beginInstall`, which reports acceptance. */
  | { type: "install_started" }
  | { type: "progress"; received: number; total: number | null }
  | { type: "installed" }
  | { type: "install_failed"; message: string };

export const initialUpdateState: UpdateState = {
  phase: "idle",
  version: null,
  open: false,
  dismissedVersion: null,
  recording: false,
  received: 0,
  total: null,
  error: null,
};

/** Install is possible only with an offered update and no recording in progress. */
export function canInstall(state: UpdateState): boolean {
  return state.phase === "available" && !state.recording;
}

/** Restarting kills the process, so it is blocked while an observation is recording. */
export function canRestart(state: UpdateState): boolean {
  return state.phase === "installed" && !state.recording;
}

/**
 * The only safe way to start an install. The caller must call `backend` install only when
 * `accepted` is true; otherwise the recording guard (or the phase) refused it and nothing may be downloaded.
 */
export function beginInstall(state: UpdateState): { state: UpdateState; accepted: boolean } {
  if (!canInstall(state)) return { state, accepted: false };
  return { state: reduce(state, { type: "install_started" }), accepted: true };
}

export function reduce(state: UpdateState, event: UpdateEvent): UpdateState {
  const busy = state.phase === "downloading" || state.phase === "installed";
  switch (event.type) {
    case "check_started":
      if (busy) return state;
      if (state.phase === "available") return event.manual ? { ...state, open: true } : state;
      return { ...state, phase: "checking", error: null, open: event.manual ? true : state.open };
    case "check_finished": {
      if (busy) return state;
      if (event.version === null) {
        return { ...state, phase: "idle", version: null, error: null, open: event.manual ? state.open : false };
      }
      const open = event.manual || state.open || event.version !== state.dismissedVersion;
      return { ...state, phase: "available", version: event.version, error: null, open };
    }
    case "check_failed":
      if (busy) return state;
      // Background failures are silent; a manual check reports them.
      if (!event.manual) return state.phase === "checking" ? { ...state, phase: "idle" } : state;
      if (state.phase === "available") return state;
      return { ...state, phase: "error", error: event.message, open: true };
    case "open":
      return state.phase === "idle" || state.phase === "checking" ? state : { ...state, open: true };
    case "dismiss":
      // The download cannot be left; an installed update may wait, and the sidebar reopens it.
      if (state.phase === "installed") return { ...state, open: false };
      if (busy) return state;
      if (state.phase === "available") return { ...state, open: false, dismissedVersion: state.version };
      if (state.phase === "error") return { ...state, phase: "idle", error: null, open: false };
      return { ...state, open: false };
    case "recording_changed":
      return { ...state, recording: event.recording };
    case "install_started":
      if (!canInstall(state)) return state;
      return { ...state, phase: "downloading", received: 0, total: null, error: null, open: true };
    case "progress":
      if (state.phase !== "downloading") return state;
      return { ...state, received: event.received, total: event.total };
    case "installed":
      if (state.phase !== "downloading") return state;
      return { ...state, phase: "installed" };
    case "install_failed":
      if (state.phase !== "downloading") return state;
      return { ...state, phase: "error", error: event.message, open: true };
  }
}
