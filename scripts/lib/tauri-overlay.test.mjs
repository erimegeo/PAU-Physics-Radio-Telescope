import { describe, expect, it } from "vitest";
import { buildOverlay, describeOverlay } from "./tauri-overlay.mjs";

const base = {
  app: {
    security: {
      csp: "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost",
      devCsp: "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost ws://localhost:1420",
    },
  },
};

const empty = { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_UPDATE_REPO: "", TAURI_UPDATER_PUBKEY: "" };
const build = (env = {}, processEnv = {}) => buildOverlay(base, { ...empty, ...env }, processEnv);

describe("Supabase origin", () => {
  it("keeps the base policy when no URL is set", () => {
    const overlay = build();
    expect(overlay.app.security).toEqual(base.app.security);
    expect(overlay.plugins).toBeUndefined();
    expect(overlay.bundle).toBeUndefined();
  });

  it("adds the origin to connect-src of both policies", () => {
    const overlay = build({ VITE_SUPABASE_URL: "https://db.example.com/rest/v1", VITE_SUPABASE_ANON_KEY: "k" });
    expect(overlay.app.security.csp).toContain("connect-src 'self' ipc: http://ipc.localhost https://db.example.com");
    expect(overlay.app.security.devCsp).toContain("ws://localhost:1420 https://db.example.com");
  });

  it("rejects an invalid URL", () => {
    expect(() => build({ VITE_SUPABASE_URL: "nope", VITE_SUPABASE_ANON_KEY: "k" })).toThrow(
      "VITE_SUPABASE_URL is not a valid URL: nope",
    );
  });

  it("allows plain http only for localhost", () => {
    expect(() => build({ VITE_SUPABASE_URL: "http://db.example.com", VITE_SUPABASE_ANON_KEY: "k" })).toThrow(
      "must use https",
    );
    expect(() => build({ VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "k" })).not.toThrow();
  });

  it("requires the anon key together with the URL", () => {
    expect(() => build({ VITE_SUPABASE_URL: "https://db.example.com" })).toThrow("VITE_SUPABASE_ANON_KEY is empty");
  });
});

describe("updater", () => {
  const set = { VITE_UPDATE_REPO: "acme/rt", TAURI_UPDATER_PUBKEY: "dGVzdA==" };

  it("adds the plugin configuration and the GitHub origin when both values are set", () => {
    const overlay = build(set);
    expect(overlay.plugins.updater).toEqual({
      pubkey: "dGVzdA==",
      endpoints: ["https://github.com/acme/rt/releases/latest/download/latest.json"],
      windows: { installMode: "passive" },
    });
    expect(overlay.app.security.csp).toContain("http://ipc.localhost https://api.github.com");
    expect(overlay.app.security.devCsp).toContain("ws://localhost:1420 https://api.github.com");
  });

  it("combines with the Supabase origin", () => {
    const overlay = build({ ...set, VITE_SUPABASE_URL: "https://db.example.com", VITE_SUPABASE_ANON_KEY: "k" });
    expect(overlay.app.security.csp).toContain("https://db.example.com https://api.github.com");
  });

  it("throws when only one of the two values is set", () => {
    expect(() => build({ VITE_UPDATE_REPO: "acme/rt" })).toThrow("TAURI_UPDATER_PUBKEY");
    expect(() => build({ TAURI_UPDATER_PUBKEY: "dGVzdA==" })).toThrow("VITE_UPDATE_REPO");
  });

  it("treats whitespace as empty", () => {
    expect(build({ VITE_UPDATE_REPO: "  ", TAURI_UPDATER_PUBKEY: " " }).plugins).toBeUndefined();
  });

  it.each(["acme", "acme/rt/extra", "ac me/rt", "https://github.com/acme/rt", "acme/", "/rt", "acme/r$t", "acme/..", "acme/.", "a/b/../c", "a/b?x", "acme/rt.git"])(
    "rejects the repository %j",
    (repo) => {
      expect(() => build({ ...set, VITE_UPDATE_REPO: repo })).toThrow("VITE_UPDATE_REPO");
    },
  );

  it("accepts dots, hyphens and underscores in the repository name", () => {
    expect(build({ ...set, VITE_UPDATE_REPO: "a-b/rt_v1.x" }).plugins.updater.endpoints[0]).toContain("a-b/rt_v1.x");
  });

  it("creates updater artifacts only when the signing key is in the process environment", () => {
    expect(build(set, {}).bundle).toBeUndefined();
    expect(build(set, { TAURI_SIGNING_PRIVATE_KEY: "" }).bundle).toBeUndefined();
    expect(build(set, { TAURI_SIGNING_PRIVATE_KEY: "key" }).bundle).toEqual({ createUpdaterArtifacts: true });
  });

  it("does not set createUpdaterArtifacts without the updater configuration", () => {
    expect(build({}, { TAURI_SIGNING_PRIVATE_KEY: "key" }).bundle).toBeUndefined();
  });
});

describe("development builds", () => {
  const set = { VITE_UPDATE_REPO: "acme/rt", TAURI_UPDATER_PUBKEY: "dGVzdA==" };
  const dev = (env = {}, processEnv = {}) => buildOverlay(base, { ...empty, ...env }, processEnv, "development");

  it("omit the updater, its GitHub origin and the updater artifacts", () => {
    const overlay = dev(set, { TAURI_SIGNING_PRIVATE_KEY: "key" });
    expect(overlay.plugins).toBeUndefined();
    expect(overlay.bundle).toBeUndefined();
    expect(overlay.app.security).toEqual(base.app.security);
  });

  it("keep the Supabase origin", () => {
    const overlay = dev({ ...set, VITE_SUPABASE_URL: "https://db.example.com", VITE_SUPABASE_ANON_KEY: "k" });
    expect(overlay.app.security.csp).toContain("http://ipc.localhost https://db.example.com");
    expect(overlay.app.security.csp).not.toContain("api.github.com");
  });

  it("still reject a half-configured updater", () => {
    expect(() => dev({ VITE_UPDATE_REPO: "acme/rt" })).toThrow("TAURI_UPDATER_PUBKEY");
  });

  it("say in the summary that the updater is disabled", () => {
    const env = { ...empty, ...set };
    const lines = describeOverlay(env, buildOverlay(base, env, {}, "development"), "development");
    expect(lines).toContain("Updater disabled in development builds");
  });

  it("differ from production builds, which keep the updater", () => {
    const env = { ...empty, ...set };
    expect(buildOverlay(base, env, {}, "production").plugins.updater).toBeDefined();
  });
});
