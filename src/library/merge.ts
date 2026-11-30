/** Merge of local and cloud observations into one list keyed by observation id (UUID). */

import { markForServer, MAX_UPLOAD_BYTES, summaryFromMeta, type ObservationSummary } from "../lib/observation";
import type { LocalObservation } from "../observe/api";
import type { RemoteObservation } from "../records/api";

export type Location = "local" | "cloud" | "both";

export type LibraryEntry = {
  id: string;
  location: Location;
  /** Local copy if present, else cloud. */
  summary: ObservationSummary;
  local: LocalObservation | null;
  remote: RemoteObservation | null;
  /** `byName` is null when only `sync.json` is known. */
  invalidation: { at: string; reason: string; byName: string | null } | null;
  /** Both copies present and their SHA-256 differ. */
  differs: boolean;
  /** Local only, not invalid, spectrum within `MAX_UPLOAD_BYTES`. */
  canUpload: boolean;
  /** Cloud only and not invalid. */
  canDownload: boolean;
};

function invalidationOf(mark: LocalObservation["sync"], remote: RemoteObservation | null): LibraryEntry["invalidation"] {
  if (remote) {
    const inv = remote.invalidation;
    return inv ? { at: inv.at, reason: inv.reason, byName: inv.byName } : null;
  }
  const inv = mark?.invalidation;
  return inv ? { at: inv.at, reason: inv.reason, byName: null } : null;
}

function entryOf(
  id: string,
  local: LocalObservation | null,
  remote: RemoteObservation | null,
  cloudKnown: boolean,
  server: string | null,
): LibraryEntry {
  // A mark written for another server says nothing about this one.
  const mark = local ? markForServer(local.sync, server) : null;
  // Without cloud data, an upload mark in sync.json is the only evidence that a cloud copy exists.
  const location: Location = local === null ? "cloud" : remote !== null || (!cloudKnown && mark !== null) ? "both" : "local";
  const invalidation = invalidationOf(mark, remote);
  const summary = local ? summaryFromMeta(local.meta) : (remote as RemoteObservation).summary;
  return {
    id,
    location,
    summary,
    local,
    remote,
    invalidation,
    differs: local !== null && remote !== null && local.meta.spectraSha256.toLowerCase() !== remote.sha256.toLowerCase(),
    canUpload: location === "local" && invalidation === null && local !== null && local.sizeBytes <= MAX_UPLOAD_BYTES,
    canDownload: location === "cloud" && invalidation === null,
  };
}

function compareEntries(a: LibraryEntry, b: LibraryEntry): number {
  const ta = Date.parse(a.summary.startedAt);
  const tb = Date.parse(b.summary.startedAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * `remotePage`: cloud rows loaded so far (newest first). `remoteForLocal`: cloud rows for the ids of all
 * local observations, fetched in the same sync. Both are `null` when the cloud is unavailable. While
 * `remoteForLocal` is known it alone decides whether a local observation has a cloud row, since rows of
 * `remotePage` may stem from earlier fetches. `server` is the configured server origin; upload marks
 * written for another server are ignored. The cloud is authoritative for invalidation; the summary of
 * a `both` entry is the local copy's. Sorted by start time, newest first.
 */
export function mergeLibrary(
  local: LocalObservation[],
  remotePage: RemoteObservation[] | null,
  remoteForLocal: RemoteObservation[] | null,
  server: string | null,
): LibraryEntry[] {
  const page = new Map<string, RemoteObservation>();
  for (const row of remotePage ?? []) page.set(row.summary.id, row);
  const forLocal = new Map<string, RemoteObservation>();
  for (const row of remoteForLocal ?? []) forLocal.set(row.summary.id, row);
  const cloudKnown = remoteForLocal !== null;

  const entries: LibraryEntry[] = [];
  const seen = new Set<string>();
  for (const l of local) {
    const id = l.meta.id;
    seen.add(id);
    const remote = (cloudKnown ? forLocal.get(id) : page.get(id)) ?? null;
    entries.push(entryOf(id, l, remote, cloudKnown, server));
  }
  for (const [id, r] of page) {
    if (!seen.has(id)) entries.push(entryOf(id, null, r, cloudKnown, server));
  }
  return entries.sort(compareEntries);
}

/** Server list order: start time descending, ties by id descending (`listObservations`). */
function listedAfter(row: RemoteObservation, last: RemoteObservation): boolean {
  const t = Date.parse(row.summary.startedAt);
  const tLast = Date.parse(last.summary.startedAt);
  if (t !== tLast) return t < tLast;
  return row.summary.id < last.summary.id;
}

/**
 * The refetched first page followed by the earlier loaded rows beyond its window. Earlier rows inside
 * the window (not after its last row in list order) are dropped, so a row deleted on the server leaves
 * the list; a first page shorter than `pageSize` holds every row, so all earlier rows are dropped.
 */
export function mergePages(first: RemoteObservation[], previous: RemoteObservation[], pageSize: number): RemoteObservation[] {
  if (first.length < pageSize) return first;
  const last = first[first.length - 1];
  const ids = new Set(first.map((row) => row.summary.id));
  return [...first, ...previous.filter((row) => !ids.has(row.summary.id) && listedAfter(row, last))];
}

/** Valid observations that exist only locally. */
export function unsyncedCount(entries: LibraryEntry[]): number {
  return entries.filter((e) => e.location === "local" && e.invalidation === null).length;
}
