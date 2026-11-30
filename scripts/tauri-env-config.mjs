// Writes the Tauri configuration overlay derived from the current .env values.
//
//   node scripts/tauri-env-config.mjs development   (used by `pnpm app:dev`)
//   node scripts/tauri-env-config.mjs production    (used by `pnpm app:build`)
//
// The base Content Security Policy in src-tauri/tauri.conf.json permits no remote origin. If
// VITE_SUPABASE_URL is set (in .env, resolved as Vite resolves it), the overlay
// src-tauri/tauri.env.json adds that single origin. Otherwise the base policy is kept and the
// app runs in local-only mode. If VITE_UPDATE_REPO and TAURI_UPDATER_PUBKEY are set, the overlay
// also configures the updater (see scripts/lib/tauri-overlay.mjs), except in development builds,
// which never update themselves. Variables in the process
// environment take precedence over .env; TAURI_SIGNING_PRIVATE_KEY is read from the process
// environment only.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { buildOverlay, describeOverlay } from "./lib/tauri-overlay.mjs";

const mode = process.argv[2] === "production" ? "production" : "development";
const root = fileURLToPath(new URL("..", import.meta.url));
const base = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const env = loadEnv(mode, root, ["VITE_", "TAURI_UPDATER_"]);

const overlay = buildOverlay(base, env, process.env, mode);
writeFileSync(new URL("../src-tauri/tauri.env.json", import.meta.url), `${JSON.stringify(overlay, null, 2)}\n`);
for (const line of describeOverlay(env, overlay, mode)) console.log(line);
