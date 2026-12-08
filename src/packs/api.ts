/**
 * Bindings for the data pack commands (`src-tauri/src/packs.rs`). Command names and request
 * bodies are checked on both sides against the contract `src-tauri/tests/fixtures/ipc.json`.
 */

import { invoke } from "@tauri-apps/api/core";

export type PackSource = { name: string; url: string; doi: string; md5: string; license: string; attribution: string };

export type PackHeader = {
  name: string;
  version: number;
  kind: string;
  createdAt: string;
  source: PackSource;
  grid: { frame: string; l0Deg: number; dlDeg: number; nl: number; b0Deg: number; dbDeg: number; nb: number };
  velocity: { v0Kms: number; dvKms: number; nv: number; frame: string; convention: string };
  unit: string;
  dtype: string;
  resolution: { fwhmDeg: number; sourceBeamFwhmDeg: number; kernelFwhmDeg: number; velocityBin: number };
};

export type InstalledPack = {
  name: string;
  version: number;
  kind: string;
  /** Lowercase hex SHA-256 of the whole pack file. */
  sha256: string;
  sizeBytes: number;
  /** ISO 8601 UTC. */
  installedAt: string;
  header: PackHeader;
};

export type PackRequest = { name: string; version: number; sha256: string };

/** Installed packs; a damaged record or a record without its file is left out. */
export function packsList(): Promise<InstalledPack[]> {
  return invoke<InstalledPack[]>("packs_list");
}

/**
 * Verifies and installs a pack. The file travels as the raw request body; `{ name, version,
 * sha256 }` goes in the `x-pack` header, percent-encoded because header values are limited to ASCII.
 * Rejects with a message when the checksum or header does not match or a recording is running.
 */
export function packsInstall(request: PackRequest, bytes: ArrayBuffer): Promise<InstalledPack> {
  return invoke<InstalledPack>("packs_install", bytes, {
    headers: { "x-pack": encodeURIComponent(JSON.stringify(request)) },
  });
}

export function packsRemove(name: string): Promise<void> {
  return invoke<void>("packs_remove", { name });
}
