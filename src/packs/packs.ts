/** Logic of the Data packs page: server query, merge with the installed list, notice rule, download. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isNetworkError } from "../auth/messages";
import { packsDownload, type DownloadProgress, type InstalledPack, type PackHeader } from "./api";

/** An active row of `public.data_packs`. */
export type ServerPack = {
  name: string;
  version: number;
  kind: string;
  header: PackHeader;
  license: string;
  attribution: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
};

export type PackStatus = "upToDate" | "update" | "serverOnly" | "localOnly" | "differs";

export type PackRow = { name: string; status: PackStatus; installed: InstalledPack | null; server: ServerPack | null };

/** Installed and server packs by name; "update" only when the server version is higher, "differs" when a lower or equal version has other content. */
export function mergePacks(installed: InstalledPack[], server: ServerPack[]): PackRow[] {
  const names = [...new Set([...installed.map((p) => p.name), ...server.map((p) => p.name)])].sort();
  return names.map((name) => {
    const local = installed.find((p) => p.name === name) ?? null;
    const remote = server.find((p) => p.name === name) ?? null;
    const status: PackStatus = !local
      ? "serverOnly"
      : !remote
        ? "localOnly"
        : remote.version > local.version
          ? "update"
          : remote.version < local.version || remote.sha256 !== local.sha256
            ? "differs"
            : "upToDate";
    return { name, status, installed: local, server: remote };
  });
}

/** The sidebar notice: an installed pack has a higher active version on the server. */
export function hasDataUpdate(rows: PackRow[]): boolean {
  return rows.some((row) => row.status === "update");
}

/** Active server packs. A missing table (old schema: 42P01, or PGRST205 from PostgREST 13+) or no connection gives an empty list; other errors throw. */
export async function fetchServerPacks(client: SupabaseClient): Promise<ServerPack[]> {
  let result;
  try {
    result = await client
      .from("data_packs")
      .select("name, version, kind, header, license, attribution, size_bytes, sha256, storage_path")
      .eq("active", true);
  } catch (failure) {
    if (isNetworkError(failure)) return [];
    throw failure;
  }
  const { data, error } = result;
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || isNetworkError(error)) return [];
    throw error;
  }
  return (data ?? []).map((row) => ({
    name: row.name,
    version: row.version,
    kind: row.kind,
    header: row.header,
    license: row.license,
    attribution: row.attribution,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    storagePath: row.storage_path,
  }));
}

const BUCKET = "data-packs";
/** Lifetime of a download link; an attempt that is resumed later asks for a new one. */
const SIGNED_URL_S = 3600;

/** "Downloading… 42 %" (rounded down), then "Installing…" while the app checks the complete file. */
function progressText({ received, total }: DownloadProgress): string {
  return received >= total ? "Installing…" : `Downloading… ${Math.floor((100 * received) / total)} %`;
}

/** Downloads and installs `pack` from the server, `null` when cancelled; the Rust side checks size and SHA-256 against the row. */
export async function downloadPack(client: SupabaseClient, pack: ServerPack, onText: (text: string) => void): Promise<InstalledPack | null> {
  const { data, error } = await client.storage.from(BUCKET).createSignedUrl(pack.storagePath, SIGNED_URL_S);
  if (error || !data) throw error ?? new Error("The server returned no download link.");
  const { name, version, sha256, sizeBytes } = pack;
  return packsDownload({ name, version, sha256, sizeBytes, url: data.signedUrl }, (progress) => onText(progressText(progress)));
}
