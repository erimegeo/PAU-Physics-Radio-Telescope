/** Shared records on the server: listing, editing, invalidation and download of spectrum files. Rows are never deleted. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fromRow, SPECTRA_BUCKET, type Invalidation, type ObservationRow, type ObservationSummary } from "../lib/observation";
import { decodeSpectra, sha256Hex } from "../lib/spectra";

export type RemoteObservation = {
  summary: ObservationSummary;
  createdBy: string;
  /** Upload time. */
  createdAt: string;
  ownerName: string;
  spectraPath: string;
  /** SHA-256 of the spectrum file, lowercase hexadecimal. */
  sha256: string;
  /** Set while the observation is invalidated; `byName` is the invalidating member. */
  invalidation: (Invalidation & { byName: string }) | null;
};

export type TeamMember = { id: string; fullName: string; role: "member" | "admin"; validObservations: number };

/** Pagination cursor: start time and id of the oldest row returned. */
export type Cursor = { startedAt: string; id: string };

type ListedRow = ObservationRow & {
  created_at: string;
  owner: { full_name: string } | null;
  invalidated_at: string | null;
  invalidated_by: string | null;
  invalid_reason: string | null;
  invalidator: { full_name: string } | null;
};

const ID_CHUNK = 100;
const PAGE = 1000;
const MAX_REASON = 500;

/** `observations` has two foreign keys to `profiles`, so each embed names its constraint. */
const LISTED_COLUMNS =
  "*, owner:profiles!observations_created_by_fkey(full_name), invalidator:profiles!observations_invalidated_by_fkey(full_name)";

function toRemote(row: ListedRow): RemoteObservation {
  return {
    summary: fromRow(row),
    createdBy: row.created_by,
    createdAt: row.created_at,
    ownerName: row.owner?.full_name ?? "Unknown member",
    spectraPath: row.spectra_path,
    sha256: row.spectra_sha256,
    invalidation:
      row.invalidated_at !== null && row.invalidated_by !== null
        ? {
            at: row.invalidated_at,
            by: row.invalidated_by,
            byName: row.invalidator?.full_name ?? "Unknown member",
            reason: row.invalid_reason ?? "",
          }
        : null,
  };
}

/** At most `limit` observations, newest first, continuing after the cursor `before` if given. */
export async function listObservations(
  client: SupabaseClient,
  options: { before?: Cursor; limit: number },
): Promise<RemoteObservation[]> {
  let query = client
    .from("observations")
    .select(LISTED_COLUMNS)
    .order("started_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(options.limit);
  if (options.before) {
    const { startedAt, id } = options.before;
    // The id breaks ties between equal start times. Values are quoted because they contain ":" and "+".
    query = query.or(`started_at.lt."${startedAt}",and(started_at.eq."${startedAt}",id.lt."${id}")`);
  }
  const { data, error } = await query;
  if (error) throw error;
  return (data as ListedRow[]).map(toRemote);
}

export function cursorOf(observation: RemoteObservation): Cursor {
  return { startedAt: observation.summary.startedAt, id: observation.summary.id };
}

/** Updates the target name and notes; measurement fields are immutable on the server. */
export async function updateText(
  client: SupabaseClient,
  id: string,
  text: { targetName: string; notes: string },
): Promise<void> {
  const { data, error } = await client
    .from("observations")
    .update({ target_name: text.targetName, notes: text.notes })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  // Without permission the server returns no error and updates no rows.
  if (data.length === 0) throw new Error("Could not edit the observation: you do not have permission or it no longer exists.");
}

/** Marks the observation invalid for the whole team; the data stay. Owner or admin only (enforced by the server). */
export async function invalidateObservation(client: SupabaseClient, id: string, reason: string): Promise<void> {
  const trimmed = reason.trim();
  if (trimmed.length === 0) throw new Error("An invalidation reason is required.");
  if ([...trimmed].length > MAX_REASON) throw new Error(`The invalidation reason must be at most ${MAX_REASON} characters.`);
  const { error } = await client.rpc("invalidate_observation", { observation_id: id, reason: trimmed });
  if (error) throw error;
}

/** Clears the invalidation. Admin only (enforced by the server). */
export async function restoreObservation(client: SupabaseClient, id: string): Promise<void> {
  const { error } = await client.rpc("restore_observation", { observation_id: id });
  if (error) throw error;
}

/** Downloads the spectrum file and verifies its SHA-256 against the record. */
export async function downloadSpectraBytes(client: SupabaseClient, remote: RemoteObservation): Promise<ArrayBuffer> {
  const { data, error } = await client.storage.from(SPECTRA_BUCKET).download(remote.spectraPath);
  if (error) throw error;
  const bytes = await data.arrayBuffer();
  if ((await sha256Hex(bytes)) !== remote.sha256) {
    throw new Error("The downloaded file does not match the digest in the record.");
  }
  return bytes;
}

/** Downloads the spectrum file, verifies size and digest, and decodes it into spectra. */
export async function downloadSpectra(client: SupabaseClient, observation: RemoteObservation): Promise<Float32Array[]> {
  const bytes = await downloadSpectraBytes(client, observation);
  const { summary } = observation;
  if (bytes.byteLength !== summary.bytes) {
    throw new Error("The downloaded file does not match the size in the record.");
  }
  return decodeSpectra(bytes, summary.format.channels);
}

/** Full row of the observation (including `source_params`), or `null` if the server has none. */
export async function fetchRow(client: SupabaseClient, id: string): Promise<ObservationRow | null> {
  const { data, error } = await client.from("observations").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as ObservationRow | null) ?? null;
}

/** The observations with the given ids that exist on the server, in chunks of `ID_CHUNK` ids per request. */
export async function fetchByIds(client: SupabaseClient, ids: string[]): Promise<RemoteObservation[]> {
  const found: RemoteObservation[] = [];
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const { data, error } = await client
      .from("observations")
      .select(LISTED_COLUMNS)
      .in("id", ids.slice(start, start + ID_CHUNK));
    if (error) throw error;
    found.push(...(data as ListedRow[]).map(toRemote));
  }
  return found;
}

/** Team members ordered by name, with the number of their observations that are not invalidated. */
export async function listTeam(client: SupabaseClient): Promise<TeamMember[]> {
  const { data: profiles, error } = await client.from("profiles").select("id, full_name, role").order("full_name");
  if (error) throw error;

  const counts = new Map<string, number>();
  for (let from = 0; ; from += PAGE) {
    const { data, error: countError } = await client
      .from("observations")
      .select("created_by")
      .is("invalidated_at", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (countError) throw countError;
    for (const row of data as { created_by: string }[]) counts.set(row.created_by, (counts.get(row.created_by) ?? 0) + 1);
    if (data.length < PAGE) break;
  }

  return (profiles as { id: string; full_name: string; role: "member" | "admin" }[])
    .map((profile) => ({
      id: profile.id,
      fullName: profile.full_name,
      role: profile.role,
      validObservations: counts.get(profile.id) ?? 0,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}
