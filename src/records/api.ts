/** Shared records on the server: listing, editing, deletion and download of spectrum files. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fromRow, SPECTRA_BUCKET, type ObservationRow, type ObservationSummary } from "../lib/observation";
import { decodeSpectra, sha256Hex } from "../lib/spectra";

export type RemoteObservation = {
  summary: ObservationSummary;
  createdBy: string;
  /** Upload time. */
  createdAt: string;
  ownerName: string;
  spectraPath: string;
};

/** Pagination cursor: start time and id of the oldest row returned. */
export type Cursor = { startedAt: string; id: string };

type ListedRow = ObservationRow & { created_at: string; owner: { full_name: string } | null };

const ID_CHUNK = 100;

function toRemote(row: ListedRow): RemoteObservation {
  return {
    summary: fromRow(row),
    createdBy: row.created_by,
    createdAt: row.created_at,
    ownerName: row.owner?.full_name ?? "Unknown member",
    spectraPath: row.spectra_path,
  };
}

/** At most `limit` observations, newest first, continuing after the cursor `before` if given. */
export async function listObservations(
  client: SupabaseClient,
  options: { before?: Cursor; limit: number },
): Promise<RemoteObservation[]> {
  let query = client
    .from("observations")
    .select("*, owner:profiles(full_name)")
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

/** Deletes the observation's file and row. Throws if nothing was deleted. */
export async function deleteObservation(client: SupabaseClient, observation: RemoteObservation): Promise<void> {
  // File first: without permission the file is left untouched and the row deletion then affects no rows.
  const removed = await client.storage.from(SPECTRA_BUCKET).remove([observation.spectraPath]);
  if (removed.error) throw removed.error;

  const { data, error } = await client.from("observations").delete().eq("id", observation.summary.id).select("id");
  if (error) throw error;
  if (data.length === 0) throw new Error("Could not delete the observation: you do not have permission or it no longer exists.");
}

/** Downloads the spectrum file, verifies size and digest, and decodes it into spectra. */
export async function downloadSpectra(client: SupabaseClient, observation: RemoteObservation): Promise<Float32Array[]> {
  const { data, error } = await client.storage.from(SPECTRA_BUCKET).download(observation.spectraPath);
  if (error) throw error;
  const bytes = await data.arrayBuffer();
  const { summary } = observation;
  if (bytes.byteLength !== summary.bytes || (await sha256Hex(bytes)) !== summary.sha256) {
    throw new Error("The downloaded file does not match the digest in the record.");
  }
  return decodeSpectra(bytes, summary.format.channels);
}

/** Subset of the given ids present on the server. */
export async function existingIds(client: SupabaseClient, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const { data, error } = await client
      .from("observations")
      .select("id")
      .in("id", ids.slice(start, start + ID_CHUNK));
    if (error) throw error;
    for (const row of data) found.add(row.id as string);
  }
  return found;
}
