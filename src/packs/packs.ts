/** Pure logic of the Data packs page: server query, merge with the installed list, notice rule, file header. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isNetworkError } from "../auth/messages";
import type { InstalledPack, PackHeader } from "./api";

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

const MAGIC = "RTPACK1\n";

/** Name and version of a pack file (magic, u32 LE length, JSON); rt-core does the full check on install. */
export function parsePackFile(bytes: ArrayBuffer): { name: string; version: number } {
  const view = new Uint8Array(bytes);
  if (view.length < 12) throw new Error("This file is not a data pack (too short).");
  for (let i = 0; i < MAGIC.length; i += 1) {
    if (view[i] !== MAGIC.charCodeAt(i)) throw new Error("This file is not a data pack.");
  }
  const end = 12 + new DataView(bytes).getUint32(8, true);
  if (end % 8 !== 0) throw new Error("The header of this data pack is misaligned.");
  if (end > view.length) throw new Error("This data pack file is truncated.");
  let header: { name?: unknown; version?: unknown };
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(view.subarray(12, end)));
  } catch {
    throw new Error("The header of this data pack is damaged.");
  }
  const { name, version } = header ?? {};
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("The pack name is invalid.");
  if (!Number.isInteger(version) || (version as number) < 1) throw new Error("The pack version is invalid.");
  return { name, version: version as number };
}
