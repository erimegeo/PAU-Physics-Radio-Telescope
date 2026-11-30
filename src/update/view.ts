/** Pure helpers for the update dialog and the sidebar entry: text, choices and storage. */

import { formatDate } from "../lib/format";
import { recordedDataChange } from "./notes";
import { formatMegabytes, type ReleaseInfo, type ReleaseNote } from "./releases";
import type { UpdateState } from "./state";

export const RECORDING_BLOCK = "Finish the observation first.";
export const UP_TO_DATE = "You have the latest version.";
export const CHECK_FAILED = "The update check failed. Check the internet connection or try again later.";
export const INSTALL_FAILED = "The update could not be downloaded or installed; try again later.";
export const RESTART_FAILED = "The app could not restart itself; quit and open it again to finish the update.";

/** `localStorage` key of the version postponed with "Later". */
export const DISMISSED_KEY = "rt-update-dismissed";

/**
 * Which backend drives the updater: the development fake (only in development builds), the Tauri
 * plugin (a production build with a configured repository, running inside the app), or none, in
 * which case no updater interface is shown.
 */
export function chooseBackend(options: {
  dev: boolean;
  hasFake: boolean;
  repo: string;
  insideTauri: boolean;
}): "fake" | "tauri" | null {
  if (options.dev && options.hasFake) return "fake";
  // Development builds carry no updater configuration (scripts/lib/tauri-overlay.mjs).
  if (options.dev) return null;
  if (options.repo.trim() !== "" && options.insideTauri) return "tauri";
  return null;
}

function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

/** Download progress as "4.1 of 9.8 MB", or "4.1 MB" when the total is unknown. */
export function progressText(received: number, total: number | null): string {
  if (received === 0 && !total) return "Starting the download";
  return total ? `${megabytes(received)} of ${formatMegabytes(total)}` : formatMegabytes(received);
}

/** Completed fraction in [0, 1]; null when the total is unknown. */
export function progressFraction(received: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.min(1, Math.max(0, received / total));
}

/**
 * The line under the dialog title. `size` is the download size [B], null when it could not be
 * read, or "loading" while the release list is being fetched (the size sentence is then omitted).
 */
export function releaseSummary(
  current: string,
  date: string | null,
  size: number | null | "loading",
  timeZone?: string,
): string {
  const parts = [`You have ${current}.`];
  const released = date ? formatDate(date, timeZone) : "";
  if (released) parts.push(`Released ${released}.`);
  if (size === null) parts.push("Size unknown.");
  else if (size !== "loading") parts.push(`Download size ${formatMegabytes(size)}.`);
  return parts.join(" ");
}

/** Heading of one version's notes: "Version 0.2.0, 3 Dec 2026". */
export function versionHeading(version: string, date: string | null, timeZone?: string): string {
  const day = date ? formatDate(date, timeZone) : "";
  return day ? `Version ${version}, ${day}` : `Version ${version}`;
}

/**
 * Notes to show, newest first: the release list when it was read and holds notes, otherwise the
 * note of the offered version from `latest.json`.
 */
export function displayNotes(
  found: { version: string; date: string | null; body: string | null },
  info: ReleaseInfo | null,
): ReleaseNote[] {
  if (info && info.notes.length > 0) return info.notes;
  return [{ version: found.version, date: found.date, body: found.body ?? "" }];
}

/** Versions whose `Recorded data` section announces a change, in the order given. */
export function recordedDataChanges(notes: ReleaseNote[]): { version: string; text: string }[] {
  const out: { version: string; text: string }[] = [];
  for (const note of notes) {
    const text = recordedDataChange(note.body);
    if (text !== null) out.push({ version: note.version, text });
  }
  return out;
}

export type SidebarView = {
  /** Label of the amber pill that opens the dialog, or null when there is nothing to show. */
  pill: string | null;
  checking: boolean;
  canCheck: boolean;
  /** Quiet status line, for example after a manual check found nothing new. */
  status: string | null;
};

/** What the sidebar shows; `upToDate` is true after a manual check that found no update. */
export function sidebarView(state: UpdateState, upToDate: boolean): SidebarView {
  const pill =
    state.phase === "available"
      ? "Update available"
      : state.phase === "downloading"
        ? "Downloading update"
        : state.phase === "installed"
          ? "Restart to update"
          : null;
  const checking = state.phase === "checking";
  return {
    pill,
    checking,
    canCheck: !checking && state.phase !== "downloading" && state.phase !== "installed",
    status: upToDate && state.phase === "idle" ? UP_TO_DATE : null,
  };
}

/** Title of the update dialog for the current phase. */
export function dialogTitle(state: UpdateState): string {
  switch (state.phase) {
    case "available":
    case "downloading":
      return `Version ${state.version ?? ""} is available`;
    case "installed":
      return `Version ${state.version ?? ""} is ready`;
    case "checking":
      return "Checking for updates";
    case "idle":
      return "You have the latest version";
    case "error":
      return "Update failed";
  }
}

/** The subset of `Storage` that is used, so tests can pass a fake. */
export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Version postponed with "Later"; null when none or when storage is unavailable. */
export function readDismissed(storage: StorageLike | null): string | null {
  try {
    return storage?.getItem(DISMISSED_KEY) || null;
  } catch {
    return null;
  }
}

/** Stores (or with null, clears) the postponed version; storage failures are ignored. */
export function writeDismissed(storage: StorageLike | null, version: string | null): void {
  try {
    if (version === null) storage?.removeItem(DISMISSED_KEY);
    else storage?.setItem(DISMISSED_KEY, version);
  } catch {
    // The preference is a convenience; without storage the dialog simply opens again next start.
  }
}
