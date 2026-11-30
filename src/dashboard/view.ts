/** What the Dashboard shows for a library entry and which actions it offers to the current user. */

import type { Role } from "../auth/session";
import { MAX_UPLOAD_BYTES } from "../lib/observation";
import type { LibraryEntry } from "../library/merge";
import { operationBlock, type UploadSummary } from "../library/sync";

/** Build and session of the person looking at the Dashboard; `userId` is `null` when signed out. */
export type Viewer = { remoteBuild: boolean; userId: string | null; role: Role | null };

export type IconState = {
  computer: boolean;
  server: boolean;
  /** What a click on the icon does; `null` when the icon is not a button. */
  action: "upload" | "download" | null;
  /** Replaces the icons while an upload or download of the entry runs. */
  busyLabel: "Uploading…" | "Downloading…" | null;
  /** Accessible name and tooltip. */
  label: string;
};

export type Actions = {
  /** `cloud`: server first, then the local copy if present. `local`: local copy only. */
  edit: "cloud" | "local" | null;
  invalidate: boolean;
  restore: boolean;
  deleteLocal: boolean;
};

/** Valid observations only on this computer, of which `oversize` exceed the upload limit. */
export type Banner = { count: number; oversize: number; uploadable: number };

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A local-only build has no cloud, so an upload mark left in `sync.json` by an earlier build is ignored. */
function effectiveLocation(entry: LibraryEntry, viewer: Viewer): LibraryEntry["location"] {
  return viewer.remoteBuild ? entry.location : "local";
}

/**
 * A local-only build shows no cloud state, so marks left in `sync.json` by an earlier remote build
 * (upload, invalidation) are dropped. Entries of a remote build are returned unchanged.
 */
export function forBuild(entries: LibraryEntry[], remoteBuild: boolean): LibraryEntry[] {
  if (remoteBuild) return entries;
  return entries.map((entry) => ({
    ...entry,
    location: "local",
    remote: null,
    invalidation: null,
    differs: false,
    canUpload: false,
    canDownload: false,
  }));
}

export function iconState(entry: LibraryEntry, viewer: Viewer, busy: boolean): IconState {
  const location = effectiveLocation(entry, viewer);
  const computer = location !== "cloud";
  const server = location !== "local";
  if (busy) {
    const busyLabel = location === "cloud" ? "Downloading…" : "Uploading…";
    return { computer, server, action: null, busyLabel, label: busyLabel };
  }
  const base = { computer, server, busyLabel: null };
  if (!viewer.remoteBuild) return { ...base, action: null, label: "On this computer" };
  if (location === "both") return { ...base, action: null, label: "On this computer and on the server" };

  const operation = location === "local" ? "upload" : "download";
  const blocked = operationBlock(entry, operation);
  if (blocked === null && viewer.userId !== null) {
    return { ...base, action: operation, label: operation === "upload" ? "Upload to the server" : "Download to this computer" };
  }
  const where = location === "local" ? "On this computer only." : "On the server only.";
  const reason = blocked ?? "Sign in to upload.";
  return { ...base, action: null, label: `${where} ${reason}` };
}

export function allowedActions(entry: LibraryEntry, viewer: Viewer): Actions {
  const deleteLocal = entry.local !== null;
  if (!viewer.remoteBuild) return { edit: entry.local ? "local" : null, invalidate: false, restore: false, deleteLocal };

  const { remote } = entry;
  const signedIn = viewer.userId !== null;
  if (!remote || !signedIn) {
    // An uploaded entry whose cloud row is unknown is not edited: the cloud copy would override the change.
    const edit = entry.location === "local" && entry.local ? "local" : null;
    return { edit, invalidate: false, restore: false, deleteLocal };
  }
  const admin = viewer.role === "admin";
  const mayModify = admin || remote.createdBy === viewer.userId;
  return {
    edit: mayModify ? "cloud" : null,
    invalidate: mayModify && remote.invalidation === null,
    restore: admin && remote.invalidation !== null,
    deleteLocal,
  };
}

/** Banner above the list, or `null` when it is hidden. */
export function bannerOf(entries: LibraryEntry[] | null, remoteBuild: boolean): Banner | null {
  if (!remoteBuild || entries === null) return null;
  const unsynced = entries.filter((entry) => entry.location === "local" && entry.invalidation === null);
  if (unsynced.length === 0) return null;
  const oversize = unsynced.filter((entry) => entry.local !== null && entry.local.sizeBytes > MAX_UPLOAD_BYTES).length;
  return { count: unsynced.length, oversize, uploadable: unsynced.filter((entry) => entry.canUpload).length };
}

export function bannerText(banner: Banner): string {
  const head = `${plural(banner.count, "observation is", "observations are")} only on this computer.`;
  if (banner.oversize === 0) return head;
  return `${head} ${plural(banner.oversize, "is", "are")} larger than 50 MB and ${banner.oversize === 1 ? "is" : "are"} skipped by Upload all.`;
}

export function uploadSummaryText(summary: UploadSummary): string {
  const parts: string[] = [];
  if (summary.uploaded > 0) parts.push(`Uploaded ${plural(summary.uploaded, "observation", "observations")}.`);
  if (summary.failed > 0) parts.push(`${summary.failed} could not be uploaded.`);
  if (summary.skippedOversize > 0) {
    parts.push(`${summary.skippedOversize} larger than 50 MB ${summary.skippedOversize === 1 ? "was" : "were"} skipped.`);
  }
  return parts.length > 0 ? parts.join(" ") : "Nothing to upload.";
}

/** First non-empty line of the notes, trimmed. */
export function firstLine(notes: string): string {
  return notes.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
}

export function locationText(entry: LibraryEntry, viewer: Viewer): string {
  if (!viewer.remoteBuild) return "On this computer";
  if (entry.location === "local") return "On this computer only";
  if (entry.location === "cloud") return "On the server only";
  return "On this computer and on the server";
}

export function deleteConfirmText(entry: LibraryEntry, viewer: Viewer): string {
  const head = "This observation will be deleted from this computer.";
  if (!viewer.remoteBuild) return `${head} This cannot be undone.`;
  if (entry.location === "both" && entry.differs) {
    return `${head} The copy on the server has different data; the spectra on this computer cannot be recovered after deletion.`;
  }
  if (entry.location === "both") return `${head} The copy on the server stays.`;
  return `${head} It was never uploaded, so it cannot be recovered.`;
}

/** Note on an invalidated observation; no period is added after a reason ending in ".", "!" or "?". */
export function invalidatedText(reason: string, hasLocal: boolean): string {
  const text = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  return `Invalidated on the server: ${text}${hasLocal ? " Delete the local copy?" : ""}`;
}

/** Spectrum file size [bytes]: the local file if present, else the size recorded on the server. */
export function sizeOf(entry: LibraryEntry): number {
  return entry.local?.sizeBytes ?? entry.summary.bytes;
}
