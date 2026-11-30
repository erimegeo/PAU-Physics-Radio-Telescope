// Writes the Tauri configuration overlay derived from the current .env values.
//
//   node scripts/tauri-env-config.mjs development   (used by `pnpm app:dev`)
//   node scripts/tauri-env-config.mjs production    (used by `pnpm app:build`)
//
// The base Content Security Policy in src-tauri/tauri.conf.json permits no remote origin. If
// VITE_SUPABASE_URL is set (in .env, resolved as Vite resolves it), the overlay
// src-tauri/tauri.env.json adds that single origin. Otherwise the base policy is kept and the
// app runs in local-only mode.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";

const mode = process.argv[2] === "production" ? "production" : "development";
const root = fileURLToPath(new URL("..", import.meta.url));
const base = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const env = loadEnv(mode, root, "VITE_");

function supabaseOrigin(raw) {
  const value = raw?.trim();
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`VITE_SUPABASE_URL is not a valid URL: ${value}`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("VITE_SUPABASE_URL must use https (plain http is only allowed for localhost).");
  }
  return url.origin;
}

function withConnectSource(policy, origin) {
  if (!origin) return policy;
  return policy
    .split(";")
    .map((part) => (part.trim().startsWith("connect-src") ? `${part.trimEnd()} ${origin}` : part))
    .join(";");
}

const origin = supabaseOrigin(env.VITE_SUPABASE_URL);
if (origin && !env.VITE_SUPABASE_ANON_KEY?.trim()) {
  throw new Error("VITE_SUPABASE_URL is set but VITE_SUPABASE_ANON_KEY is empty. Set both, or leave both empty for local-only mode.");
}

const { csp, devCsp } = base.app.security;
const overlay = { app: { security: { csp: withConnectSource(csp, origin), devCsp: withConnectSource(devCsp, origin) } } };
writeFileSync(new URL("../src-tauri/tauri.env.json", import.meta.url), `${JSON.stringify(overlay, null, 2)}\n`);
console.log(origin ? `Remote database: ${origin} (${mode})` : `No remote database configured: local-only build (${mode})`);
