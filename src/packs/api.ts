/**
 * Bindings for the data pack commands (`src-tauri/src/packs.rs`). Command names and request
 * bodies are checked on both sides against the contract `src-tauri/tests/fixtures/ipc.json`.
 */

import { Channel, invoke } from "@tauri-apps/api/core";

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

/** A server pack to download: its row and a signed URL of its file. */
export type DownloadRequest = { name: string; version: number; sha256: string; sizeBytes: number; url: string };

/** Bytes of the download on disk and the pack's size. */
export type DownloadProgress = { received: number; total: number };

/** Installed packs; a damaged record or a record without its file is left out. */
export function packsList(): Promise<InstalledPack[]> {
  return invoke<InstalledPack[]>("packs_list");
}

/**
 * Downloads a pack into the packs folder, resuming an interrupted download, and installs it once its
 * size and SHA-256 match the request; `null` when it was cancelled. Progress arrives once the server
 * answers, at least every MiB and at the end. Rejects with a message when the file does not match or
 * while a recording runs.
 */
export function packsDownload(request: DownloadRequest, onProgress: (progress: DownloadProgress) => void): Promise<InstalledPack | null> {
  return invoke<InstalledPack | null>("packs_download", { request, onProgress: new Channel<DownloadProgress>(onProgress) });
}

/** Stops the download of `name`; what has arrived is kept for the next attempt. */
export function packsDownloadCancel(name: string): Promise<void> {
  return invoke<void>("packs_download_cancel", { name });
}

/** Installs the pack file `path`; without it the app asks for a file. `null` when that dialog is cancelled. */
export function packsInstallFile(path?: string): Promise<InstalledPack | null> {
  return invoke<InstalledPack | null>("packs_install_file", { path: path ?? null });
}

export function packsRemove(name: string): Promise<void> {
  return invoke<void>("packs_remove", { name });
}
