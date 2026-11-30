// Pure construction of the Tauri configuration overlay (src-tauri/tauri.env.json) from the build
// environment. Used by scripts/tauri-env-config.mjs; kept free of file and process access so it
// can be tested.

const GITHUB_API_ORIGIN = "https://api.github.com";
const REPO_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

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

function withConnectSource(policy, origins) {
  if (origins.length === 0) return policy;
  return policy
    .split(";")
    .map((part) => (part.trim().startsWith("connect-src") ? `${part.trimEnd()} ${origins.join(" ")}` : part))
    .join(";");
}

/** Updater settings from VITE_UPDATE_REPO and TAURI_UPDATER_PUBKEY, or null when both are empty. */
function updaterConfig(env) {
  const repo = env.VITE_UPDATE_REPO?.trim() ?? "";
  const pubkey = env.TAURI_UPDATER_PUBKEY?.trim() ?? "";
  if (!repo && !pubkey) return null;
  if (!repo) {
    throw new Error("TAURI_UPDATER_PUBKEY is set but VITE_UPDATE_REPO is empty. Set both, or leave both empty to build without updates.");
  }
  if (!pubkey) {
    throw new Error("VITE_UPDATE_REPO is set but TAURI_UPDATER_PUBKEY is empty. Set both, or leave both empty to build without updates.");
  }
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`VITE_UPDATE_REPO must have the form owner/repository: ${repo}`);
  }
  const [owner, name] = repo.split("/");
  // The pattern admits "." and ".."; URL normalization would move the endpoint to another path.
  if ([owner, name].some((part) => part === "." || part === "..") || name.endsWith(".git")) {
    throw new Error(`VITE_UPDATE_REPO is not a valid repository name (no ".", ".." or ".git" suffix): ${repo}`);
  }
  return {
    pubkey,
    endpoints: [`https://github.com/${repo}/releases/latest/download/latest.json`],
    windows: { installMode: "passive" },
  };
}

/**
 * Builds the overlay for `baseConfig` (the parsed tauri.conf.json). `env` holds VITE_SUPABASE_URL,
 * VITE_SUPABASE_ANON_KEY, VITE_UPDATE_REPO and TAURI_UPDATER_PUBKEY; `processEnv` is the process
 * environment, from which only TAURI_SIGNING_PRIVATE_KEY is read (its presence enables updater
 * artifacts, so builds without the key still succeed). In `development` mode the updater values are
 * validated but not applied, so a development binary never replaces itself with a release.
 */
export function buildOverlay(baseConfig, env, processEnv, mode = "production") {
  const supabase = supabaseOrigin(env.VITE_SUPABASE_URL);
  if (supabase && !env.VITE_SUPABASE_ANON_KEY?.trim()) {
    throw new Error("VITE_SUPABASE_URL is set but VITE_SUPABASE_ANON_KEY is empty. Set both, or leave both empty for local-only mode.");
  }
  const configured = updaterConfig(env);
  const updater = mode === "development" ? null : configured;

  const origins = [supabase, updater && GITHUB_API_ORIGIN].filter(Boolean);
  const { csp, devCsp } = baseConfig.app.security;
  const overlay = { app: { security: { csp: withConnectSource(csp, origins), devCsp: withConnectSource(devCsp, origins) } } };
  if (updater) {
    overlay.plugins = { updater };
    if (processEnv.TAURI_SIGNING_PRIVATE_KEY?.trim()) overlay.bundle = { createUpdaterArtifacts: true };
  }
  return overlay;
}

/** Summary lines for the build log. */
export function describeOverlay(env, overlay, mode) {
  const origin = supabaseOrigin(env.VITE_SUPABASE_URL);
  const remote = origin ? `Remote database: ${origin} (${mode})` : `No remote database configured: local-only build (${mode})`;
  let updates = "No update source configured: updater disabled";
  if (mode === "development") {
    updates = "Updater disabled in development builds";
  } else if (overlay.plugins?.updater) {
    updates = `Updates: ${overlay.plugins.updater.endpoints[0]}${overlay.bundle ? " (updater artifacts enabled)" : ""}`;
  }
  return [remote, updates];
}
