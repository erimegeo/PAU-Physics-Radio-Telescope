/** Adapter between the update logic and the Tauri updater and process plugins. */

import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

/**
 * An update offered by a check. It owns the Rust-side resource: `install` is only reachable through
 * it (so installing before checking is impossible), and `close` releases the resource when the
 * offer is discarded without installing.
 */
export type FoundUpdate = {
  version: string;
  currentVersion: string;
  date: string | null;
  body: string | null;
  /** Parsed `latest.json` as served by the release. */
  rawJson: unknown;
  /** Downloads and installs; `total` is null until the server reports a length. Call only after `beginInstall` accepted. */
  install(onProgress: (received: number, total: number | null) => void): Promise<void>;
  close(): Promise<void>;
};

export interface UpdaterBackend {
  /** A new check closes the previous offer unless its install is running. */
  check(): Promise<FoundUpdate | null>;
  relaunch(): Promise<void>;
  /** Updater platform key, for example `darwin-aarch64`. */
  platform(): Promise<string>;
  currentVersion(): Promise<string>;
}

export function tauriBackend(): UpdaterBackend {
  let previous: { update: Update; installing: boolean } | null = null;
  return {
    async check() {
      const update = await check();
      if (previous && !previous.installing) {
        await previous.update.close().catch(() => undefined);
      }
      previous = null;
      if (!update) return null;
      const entry = { update, installing: false };
      previous = entry;
      return {
        version: update.version,
        currentVersion: update.currentVersion,
        date: update.date ?? null,
        body: update.body ?? null,
        rawJson: update.rawJson,
        async install(onProgress) {
          entry.installing = true;
          let received = 0;
          let total: number | null = null;
          try {
            await update.downloadAndInstall((event) => {
              if (event.event === "Started") {
                total = event.data.contentLength ?? null;
                onProgress(received, total);
              } else if (event.event === "Progress") {
                received += event.data.chunkLength;
                onProgress(received, total);
              }
            });
          } finally {
            entry.installing = false;
          }
        },
        close: () => update.close(),
      };
    },
    relaunch: () => relaunch(),
    platform: () => invoke<string>("app_platform"),
    currentVersion: () => getVersion(),
  };
}
