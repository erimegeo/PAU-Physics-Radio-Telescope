/**
 * React hook that drives the update state machine: periodic and manual checks, the one-time
 * release lookup per new version, install with progress, and restart.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { insideTauri } from "../lib/api";
import { useRecorder } from "../observe/recorder";
import { tauriBackend, type FoundUpdate, type UpdaterBackend } from "./backend";
import { assetNameFromUrl, fetchReleaseInfo, platformAssetUrl, type ReleaseInfo, type ReleaseNote } from "./releases";
import { beginInstall, canRestart, initialUpdateState, reduce, type UpdateEvent, type UpdateState } from "./state";
import {
  CHECK_FAILED,
  chooseBackend,
  displayNotes,
  INSTALL_FAILED,
  readDismissed,
  RESTART_FAILED,
  writeDismissed,
} from "./view";

/** Interval of the background check [ms]; it reads only `latest.json`. */
export const CHECK_INTERVAL_MS = 300_000;

const REPO = (import.meta.env.VITE_UPDATE_REPO ?? "").trim();

/** Development fake: a backend plus an optional stand-in for the GitHub release lookup. */
export type DevFakeBackend = UpdaterBackend & {
  releaseInfo?(current: string, latest: string): Promise<ReleaseInfo>;
};

declare global {
  interface Window {
    /** Development builds only: replaces the updater backend so the dialog can be tried in a browser. */
    __RT_UPDATER_FAKE__?: DevFakeBackend;
    /** Development builds only: true acts as a running observation, to try the install guard. */
    __RT_UPDATER_FAKE_RECORDING__?: boolean;
  }
}

// Assigning `window.__RT_UPDATER_FAKE__` (or `__RT_UPDATER_FAKE_RECORDING__`) in the console takes
// effect at once. The block is removed from production builds, where neither property is read.
let devFake: DevFakeBackend | undefined;
let devRecording = false;
const devListeners = new Set<() => void>();
if (import.meta.env.DEV && typeof window !== "undefined") {
  devFake = window.__RT_UPDATER_FAKE__;
  devRecording = window.__RT_UPDATER_FAKE_RECORDING__ === true;
  const notify = () => {
    for (const listener of devListeners) listener();
  };
  Object.defineProperty(window, "__RT_UPDATER_FAKE__", {
    configurable: true,
    get: () => devFake,
    set: (value: DevFakeBackend | undefined) => {
      devFake = value ?? undefined;
      notify();
    },
  });
  Object.defineProperty(window, "__RT_UPDATER_FAKE_RECORDING__", {
    configurable: true,
    get: () => devRecording,
    set: (value: unknown) => {
      devRecording = value === true;
      notify();
    },
  });
}

function subscribeDev(listener: () => void) {
  devListeners.add(listener);
  return () => {
    devListeners.delete(listener);
  };
}

const useDevFake = () => useSyncExternalStore(subscribeDev, () => devFake);
const useDevRecording = () => useSyncExternalStore(subscribeDev, () => devRecording);

export type UpdaterSource = {
  backend: UpdaterBackend;
  /** Release notes and download size for a newly found version; called once per version. */
  loadReleaseInfo(found: FoundUpdate): Promise<ReleaseInfo>;
};

async function githubReleaseInfo(backend: UpdaterBackend, found: FoundUpdate): Promise<ReleaseInfo> {
  const url = platformAssetUrl(found.rawJson, await backend.platform());
  return fetchReleaseInfo(
    (input, init) => fetch(input, init),
    REPO,
    found.currentVersion,
    found.version,
    url ? assetNameFromUrl(url) : "",
    url,
  );
}

/** The backend in use, or null when the updater is disabled (no repository, or outside the app). */
export function useUpdaterSource(): UpdaterSource | null {
  const fake = useDevFake();
  return useMemo(() => {
    const kind = chooseBackend({
      dev: import.meta.env.DEV,
      hasFake: fake !== undefined,
      repo: REPO,
      insideTauri: insideTauri(),
    });
    if (import.meta.env.DEV && kind === "fake" && fake) {
      return {
        backend: fake,
        loadReleaseInfo: (found) =>
          fake.releaseInfo
            ? fake.releaseInfo(found.currentVersion, found.version)
            : Promise.reject(new Error("The fake backend has no release list")),
      };
    }
    if (kind === "tauri") {
      const backend = tauriBackend();
      return { backend, loadReleaseInfo: (found) => githubReleaseInfo(backend, found) };
    }
    return null;
  }, [fake]);
}

/** What the dialog shows about the offered version. */
export type Offer = {
  version: string;
  currentVersion: string;
  date: string | null;
  notes: ReleaseNote[];
  /** Download size [B]; null when unknown, "loading" while the release list is read. */
  sizeBytes: number | null | "loading";
};

export type Updater = {
  enabled: boolean;
  state: UpdateState;
  /** Version of the running app; null until known. */
  currentVersion: string | null;
  /** Details of `state.version`; null when nothing is offered. */
  offer: Offer | null;
  /** A manual check found no update. */
  upToDate: boolean;
  restartError: string | null;
  checkNow(): void;
  install(): void;
  later(): void;
  open(): void;
  restart(): void;
};

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function useUpdater(source: UpdaterSource | null): Updater {
  const [state, setState] = useState<UpdateState>(() => ({
    ...initialUpdateState,
    dismissedVersion: readDismissed(browserStorage()),
  }));
  const stateRef = useRef(state);
  const commit = useCallback((next: UpdateState) => {
    stateRef.current = next;
    setState(next);
  }, []);
  const apply = useCallback((event: UpdateEvent) => commit(reduce(stateRef.current, event)), [commit]);

  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [upToDate, setUpToDate] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  /** The latest offer; replaced on every check (the backend closes the previous one). */
  const foundRef = useRef<FoundUpdate | null>(null);
  /** Source whose check is running; one check at a time per source. */
  const checking = useRef<UpdaterSource | null>(null);
  const manualWaiting = useRef(false);
  const looked = useRef(new Set<string>());
  const sourceRef = useRef(source);
  sourceRef.current = source;

  useEffect(() => {
    writeDismissed(browserStorage(), state.dismissedVersion);
  }, [state.dismissedVersion]);

  const devRecordingNow = useDevRecording();
  const recording = useRecorder().recording !== null || (import.meta.env.DEV && devRecordingNow);
  useEffect(() => {
    if (stateRef.current.recording !== recording) apply({ type: "recording_changed", recording });
  }, [recording, apply]);

  // A new source (in development, a replaced fake) starts from a clean state.
  useEffect(() => {
    foundRef.current = null;
    looked.current = new Set();
    setOffer(null);
    setUpToDate(false);
    setRestartError(null);
    setCurrentVersion(null);
    const { dismissedVersion, recording: recordingNow } = stateRef.current;
    commit({ ...initialUpdateState, dismissedVersion, recording: recordingNow });
    if (!source) return;
    let alive = true;
    source.backend.currentVersion().then(
      (version) => alive && setCurrentVersion(version),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [source, commit]);

  const showOffer = useCallback(
    (found: FoundUpdate) => {
      setOffer((previous) =>
        previous?.version === found.version
          ? { ...previous, currentVersion: found.currentVersion, date: found.date }
          : {
              version: found.version,
              currentVersion: found.currentVersion,
              date: found.date,
              notes: displayNotes(found, null),
              sizeBytes: "loading",
            },
      );
      // At most one release lookup per version; a failure keeps the manifest note and an unknown size.
      if (!source || looked.current.has(found.version)) return;
      looked.current.add(found.version);
      const settle = (info: ReleaseInfo | null) =>
        setOffer((previous) =>
          previous?.version === found.version
            ? { ...previous, notes: displayNotes(found, info), sizeBytes: info ? info.sizeBytes : null }
            : previous,
        );
      source.loadReleaseInfo(found).then(settle, () => settle(null));
    },
    [source],
  );

  const runCheck = useCallback(
    async (manual: boolean) => {
      if (!source) return;
      const phase = stateRef.current.phase;
      if (phase === "downloading" || phase === "installed") return;
      if (manual) setUpToDate(false);
      if (checking.current === source) {
        // One check at a time; a manual request reports the result of the running one.
        if (manual) {
          manualWaiting.current = true;
          apply({ type: "check_started", manual: true });
        }
        return;
      }
      checking.current = source;
      apply({ type: "check_started", manual });
      try {
        const found = await source.backend.check();
        if (sourceRef.current !== source) return;
        const reported = manual || manualWaiting.current;
        foundRef.current = found;
        apply({ type: "check_finished", version: found?.version ?? null, manual: reported });
        if (found) showOffer(found);
        else if (reported) setUpToDate(true);
      } catch (error) {
        if (sourceRef.current !== source) return;
        const reported = manual || manualWaiting.current;
        // Background failures stay silent: a release that is being published can fail for minutes.
        if (reported) console.error("Update check failed", error);
        apply({ type: "check_failed", message: CHECK_FAILED, manual: reported });
      } finally {
        if (checking.current === source) {
          checking.current = null;
          manualWaiting.current = false;
        }
      }
    },
    [source, apply, showOffer],
  );

  useEffect(() => {
    if (!source) return;
    void runCheck(false);
    const timer = window.setInterval(() => void runCheck(false), CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [source, runCheck]);

  const install = useCallback(() => {
    const found = foundRef.current;
    if (!found) return;
    const { state: next, accepted } = beginInstall(stateRef.current);
    if (!accepted) return;
    commit(next);
    found
      .install((received, total) => apply({ type: "progress", received, total }))
      .then(
        () => apply({ type: "installed" }),
        (error: unknown) => {
          console.error("Update install failed", error);
          apply({ type: "install_failed", message: INSTALL_FAILED });
        },
      );
  }, [apply, commit]);

  const restart = useCallback(() => {
    if (!source || !canRestart(stateRef.current)) return;
    setRestartError(null);
    source.backend.relaunch().catch((error: unknown) => {
      console.error("Restart failed", error);
      setRestartError(RESTART_FAILED);
    });
  }, [source]);

  const checkNow = useCallback(() => void runCheck(true), [runCheck]);
  const later = useCallback(() => apply({ type: "dismiss" }), [apply]);
  const open = useCallback(() => apply({ type: "open" }), [apply]);

  return {
    enabled: source !== null,
    state,
    currentVersion,
    offer: offer && offer.version === state.version ? offer : null,
    upToDate,
    restartError,
    checkNow,
    install,
    later,
    open,
    restart,
  };
}
