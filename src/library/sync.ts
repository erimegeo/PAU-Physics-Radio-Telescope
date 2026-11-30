/**
 * Behaviour of the library: cloud-authoritative metadata sync, download of a cloud observation
 * into local storage, and upload of local observations. Dependencies are injected for testing.
 */

import { describeError, isNetworkError } from "../auth/messages";
import {
  markForServer,
  MAX_UPLOAD_BYTES,
  metaFromRow,
  type Invalidation,
  type ObservationMeta,
  type ObservationRow,
  type SyncState,
} from "../lib/observation";
import { sendObservation, type UploadDeps } from "../observe/upload";
import type { RemoteObservation } from "../records/api";
import type { LibraryEntry } from "./merge";

export type SyncDeps = {
  clearUploaded(id: string): Promise<void>;
  updateText(id: string, targetName: string, notes: string): Promise<unknown>;
  markUploaded(id: string, sync: SyncState): Promise<void>;
  importObservation(meta: ObservationMeta, sync: SyncState, bytes: ArrayBuffer): Promise<unknown>;
  /** Full row on the server (`source_params` is not part of `RemoteObservation`); `null` if absent. */
  fetchRow(id: string): Promise<ObservationRow | null>;
  /** Spectrum file of a cloud observation, digest verified. */
  downloadBytes(remote: RemoteObservation): Promise<ArrayBuffer>;
  upload: UploadDeps;
};

function sameInvalidation(a: Invalidation | null | undefined, b: Invalidation | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.at === b.at && a.by === b.by && a.reason === b.reason;
}

/** Cloud invalidation as stored in `sync.json` (without the member's name). */
function storedInvalidation(remote: RemoteObservation): Invalidation | null {
  const inv = remote.invalidation;
  return inv ? { at: inv.at, by: inv.by, reason: inv.reason } : null;
}

async function syncEntry(deps: SyncDeps, entry: LibraryEntry, server: string | null): Promise<boolean> {
  const { local, remote } = entry;
  if (!local) return false;
  // A mark written for another server is neither cleared nor rewritten.
  const mark = markForServer(local.sync, server);
  const foreign = local.sync !== null && mark === null;
  // `location === "local"` with an upload mark means the cloud was reachable and holds no row.
  if (entry.location === "local") {
    if (mark === null) return false;
    await deps.clearUploaded(entry.id);
    return true;
  }
  if (!remote) return false;

  let changed = false;
  const { targetName, notes } = remote.summary;
  if (local.meta.targetName !== targetName || local.meta.notes !== notes) {
    await deps.updateText(entry.id, targetName, notes);
    changed = true;
  }
  if (foreign) return changed;
  const cloud = storedInvalidation(remote);
  if (mark === null) {
    // Uploaded from elsewhere or marked before the mark existed: the row stands in for the upload record.
    await deps.markUploaded(entry.id, { uploadedAt: remote.createdAt, ownerId: remote.createdBy, invalidation: cloud, server });
    changed = true;
  } else if (!sameInvalidation(mark.invalidation, cloud)) {
    await deps.markUploaded(entry.id, { uploadedAt: mark.uploadedAt, ownerId: mark.ownerId, invalidation: cloud, server });
    changed = true;
  }
  return changed;
}

/**
 * Brings local observations in line with the cloud, which is authoritative. `server` is the configured
 * server origin; marks written for another server are left as they are. Failures of single entries are
 * skipped and retried at the next sync. Returns the number of changed entries.
 */
export async function syncMetadata(deps: SyncDeps, entries: LibraryEntry[], server: string | null): Promise<number> {
  let changed = 0;
  for (const entry of entries) {
    try {
      if (await syncEntry(deps, entry, server)) changed += 1;
    } catch {
      // Retried at the next sync.
    }
  }
  return changed;
}

/** Stores a cloud observation locally, with the server row's metadata and the verified spectrum file. */
export async function downloadEntry(deps: SyncDeps, entry: LibraryEntry, server: string | null): Promise<void> {
  const { remote } = entry;
  if (!remote) throw new Error("This observation is not on the server.");
  const row = await deps.fetchRow(entry.id);
  if (!row) throw new Error("The observation no longer exists on the server.");
  const bytes = await deps.downloadBytes(remote);
  const sync: SyncState = { uploadedAt: remote.createdAt, ownerId: remote.createdBy, invalidation: null, server };
  await deps.importObservation(metaFromRow(row), sync, bytes);
}

export const OFFLINE_NOTICE = "Offline: showing observations on this computer.";

/**
 * Notice for a failed cloud fetch. Errors carrying a PostgREST or Postgres code (schema mismatch, row
 * level security, expired JWT) were answered by the server; anything else, including a failed `fetch`,
 * is treated as no connection.
 */
export function cloudNotice(error: unknown): string {
  const object = error !== null && typeof error === "object" ? (error as { code?: unknown; message?: unknown }) : null;
  const code = object?.code;
  if (typeof code === "string" && code !== "" && !isNetworkError(error)) {
    const message = typeof object?.message === "string" ? object.message : "";
    return `The server rejected the request (${code}): ${message}`;
  }
  return OFFLINE_NOTICE;
}

export type UploadSummary = { uploaded: number; failed: number; skippedOversize: number };

function isOversize(entry: LibraryEntry): boolean {
  return entry.location === "local" && entry.invalidation === null && entry.local !== null && entry.local.sizeBytes > MAX_UPLOAD_BYTES;
}

/** Uploads one local observation; `null` on success, else the message to display. */
export async function uploadOne(deps: SyncDeps, entry: LibraryEntry, userId: string): Promise<string | null> {
  if (!entry.local) return "This observation is not stored on this computer.";
  const result = await sendObservation(deps.upload, entry.local.meta, userId, new Date());
  return result.ok ? null : result.message;
}

/** Uploads every uploadable local observation, one after another; a failure does not stop the rest. */
export async function uploadAll(
  deps: SyncDeps,
  entries: LibraryEntry[],
  userId: string,
  onProgress: (done: number, total: number) => void,
): Promise<UploadSummary> {
  const queue = entries.filter((entry) => entry.canUpload);
  const summary: UploadSummary = { uploaded: 0, failed: 0, skippedOversize: entries.filter(isOversize).length };
  onProgress(0, queue.length);
  for (const [index, entry] of queue.entries()) {
    let message: string | null;
    try {
      message = await uploadOne(deps, entry, userId);
    } catch (error) {
      message = describeError(error);
    }
    if (message === null) summary.uploaded += 1;
    else summary.failed += 1;
    onProgress(index + 1, queue.length);
  }
  return summary;
}

/** Runs operations one at a time; a sync request while another is queued shares its run. */
export class OperationQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pendingSync: Promise<void> | null = null;

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** The operation passed first while a sync is still waiting for its turn is the one that runs. */
  requestSync(operation: () => Promise<void>): Promise<void> {
    if (this.pendingSync) return this.pendingSync;
    const pending = this.run(async () => {
      this.pendingSync = null;
      await operation();
    });
    this.pendingSync = pending;
    return pending;
  }
}

/** Reason an operation is not allowed for the entry, or `null` if it is. */
export function operationBlock(entry: LibraryEntry, operation: "download" | "upload"): string | null {
  if (operation === "download") {
    if (entry.canDownload) return null;
    if (entry.invalidation) return "This observation has been invalidated and cannot be downloaded.";
    return "This observation is already stored on this computer or is not on the server.";
  }
  if (entry.canUpload) return null;
  if (entry.invalidation) return "This observation has been invalidated and cannot be uploaded.";
  if (entry.local && entry.local.sizeBytes > MAX_UPLOAD_BYTES) return "The file is larger than 50 MB and cannot be uploaded.";
  return "This observation is not stored only on this computer.";
}

/** Counts sessions (sign-in, sign-out, user change); work started in an earlier one must not publish results. */
export class SessionGeneration {
  private value = 0;
  bump(): void {
    this.value += 1;
  }
  /** Token to compare later with `isCurrent`. */
  token(): number {
    return this.value;
  }
  isCurrent(token: number): boolean {
    return token === this.value;
  }
}
