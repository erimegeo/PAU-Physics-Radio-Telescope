/**
 * Upload of a local observation to the shared database. Idempotent: repeated uploads of the same
 * observation leave one row and one file. The local "uploaded" mark is written only after every
 * step has succeeded. Dependencies are injected for testing.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "../auth/messages";
import {
  MAX_UPLOAD_BYTES,
  SPECTRA_BUCKET,
  spectraBytes,
  spectraPath,
  toRow,
  type ObservationMeta,
  type ObservationRow,
  type SyncState,
} from "../lib/observation";
import { sha256Hex } from "../lib/spectra";
import { observeMarkUploaded, observeReadSpectra } from "./api";

export type UploadDeps = {
  readSpectra(id: string): Promise<ArrayBuffer>;
  /** Owner and file digest of the row on the server; `null` if there is no row. */
  fetchRow(id: string): Promise<{ createdBy: string; sha256: string } | null>;
  uploadFile(path: string, bytes: ArrayBuffer): Promise<void>;
  /** `conflict` is set if a row with the same id already exists. */
  insertRow(row: ObservationRow): Promise<{ conflict: boolean }>;
  markUploaded(id: string, sync: SyncState): Promise<void>;
  /** Origin of the server, recorded in the upload mark. */
  server: string | null;
};

export type SendResult = { ok: true; already: boolean } | { ok: false; message: string };

const DIFFERENT_ON_SERVER = "The server has a different observation with the same id. This observation was not uploaded.";
const OTHER_OWNER =
  "The server has another member's record with this id. This observation was not uploaded; tell the team admin.";
const UPLOAD_REFUSED =
  "The server did not accept the file. Possible reasons: another account has already uploaded this observation's file, " +
  "your storage quota is full, or the session lacks permission.";
const NO_PERMISSION = "You do not have permission for this action.";

function megabytes(bytes: number): string {
  return String(Math.round((bytes / (1024 * 1024)) * 10) / 10);
}

export async function sendObservation(
  deps: UploadDeps,
  meta: ObservationMeta,
  userId: string,
  now: Date,
): Promise<SendResult> {
  const expectedBytes = spectraBytes(meta);
  if (expectedBytes > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      message:
        `The file is ${megabytes(expectedBytes)} MB; at most 50 MB can be uploaded to the server. ` +
        "Choose a shorter observation or a longer integration time per spectrum.",
    };
  }

  try {
    // An existing row means the file is already on the server and is not uploaded again. The row may
    // belong to another member who uploaded from the same computer; the server permits only the member
    // who first uploaded the file for an id to insert the row for that id.
    const existing = await deps.fetchRow(meta.id);
    if (existing) {
      if (existing.sha256 !== meta.spectraSha256) return { ok: false, message: DIFFERENT_ON_SERVER };
      await deps.markUploaded(meta.id, { uploadedAt: now.toISOString(), ownerId: existing.createdBy, server: deps.server });
      return { ok: true, already: true };
    }

    const bytes = await deps.readSpectra(meta.id);
    if (bytes.byteLength !== expectedBytes || (await sha256Hex(bytes)) !== meta.spectraSha256) {
      return { ok: false, message: "The local file does not match its metadata; the observation was not uploaded." };
    }

    // Uploaded with overwrite, so an interrupted upload can be retried.
    try {
      await deps.uploadFile(spectraPath(userId, meta.id), bytes);
    } catch (error) {
      const message = describeError(error);
      return { ok: false, message: message === NO_PERMISSION ? UPLOAD_REFUSED : message };
    }

    let already = false;
    const inserted = await deps.insertRow(toRow(meta, userId));
    if (inserted.conflict) {
      // Row already present, possibly inserted by an earlier attempt whose response was lost.
      const winner = await deps.fetchRow(meta.id);
      if (!winner || winner.sha256 !== meta.spectraSha256) return { ok: false, message: DIFFERENT_ON_SERVER };
      // Having uploaded the file, this member should also own the row. Otherwise the state is
      // inconsistent; the file is left in place and no upload mark is written.
      if (winner.createdBy !== userId) return { ok: false, message: OTHER_OWNER };
      already = true;
    }

    await deps.markUploaded(meta.id, { uploadedAt: now.toISOString(), ownerId: userId, server: deps.server });
    return { ok: true, already };
  } catch (error) {
    return { ok: false, message: describeError(error) };
  }
}

/** Production dependencies: local files through the Tauri commands, the server through the Supabase client. */
export function uploadDeps(
  client: SupabaseClient,
  local: Pick<UploadDeps, "readSpectra" | "markUploaded">,
  server: string | null,
): UploadDeps {
  return {
    ...local,
    server,
    async fetchRow(id) {
      const { data, error } = await client.from("observations").select("created_by, spectra_sha256").eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? { createdBy: data.created_by as string, sha256: data.spectra_sha256 as string } : null;
    },
    async uploadFile(path, bytes) {
      const { error } = await client.storage
        .from(SPECTRA_BUCKET)
        .upload(path, bytes, { contentType: "application/octet-stream", upsert: true });
      if (error) throw error;
    },
    async insertRow(row) {
      const { error } = await client.from("observations").insert(row);
      if (!error) return { conflict: false };
      if (error.code === "23505") return { conflict: true };
      throw error;
    },
  };
}

/** Dependencies wired to the app's Tauri commands; `server` is the configured server origin. */
export function appUploadDeps(client: SupabaseClient, server: string | null): UploadDeps {
  return uploadDeps(client, { readSpectra: observeReadSpectra, markUploaded: observeMarkUploaded }, server);
}
