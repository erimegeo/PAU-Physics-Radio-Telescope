// Generates the updater signing key pair and says where each value goes.
//
//   pnpm updater:keys
//
// The private key is written to ~/.tauri/<repository-name>.key and is never printed. The CLI asks
// for a password interactively; remember it, it becomes a GitHub secret.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoNameFromRemote } from "./lib/release.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

function repoName() {
  const git = spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" });
  const fromRemote = git.status === 0 ? repoNameFromRemote(git.stdout) : null;
  return fromRemote ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name;
}

const dir = join(homedir(), ".tauri");
const keyPath = join(dir, `${repoName()}.key`);
if (existsSync(keyPath)) {
  console.error(`${keyPath} already exists. Move it away first; overwriting would orphan the installed apps.`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });

// On Windows pnpm is a .cmd script, which only a shell can start; the shell joins the arguments
// unquoted, so the key path (which may contain spaces) is quoted there.
const windows = process.platform === "win32";
const run = spawnSync("pnpm", ["tauri", "signer", "generate", "-w", windows ? `"${keyPath}"` : keyPath], {
  cwd: root,
  stdio: "inherit",
  shell: windows,
});
if (run.error) {
  console.error(`Key generation could not start: ${run.error.message}`);
  process.exit(1);
}
if (run.status !== 0) {
  console.error("Key generation failed.");
  process.exit(run.status ?? 1);
}

const publicKey = readFileSync(`${keyPath}.pub`, "utf8").trim();
console.log(`
Private key: ${keyPath}  (keep it; it is never printed)
Public key:
${publicKey}

Where each value goes:
  .env (local builds)                 TAURI_UPDATER_PUBKEY=<public key above>, VITE_UPDATE_REPO=<owner>/<repo>
  GitHub variable (Settings, Secrets and variables, Actions, Variables)
                                      TAURI_UPDATER_PUBKEY = <public key above>
  GitHub secret                       TAURI_SIGNING_PRIVATE_KEY = contents of ${keyPath}
  GitHub secret                       TAURI_SIGNING_PRIVATE_KEY_PASSWORD = the password you just chose

Lose the private key and installed apps can no longer verify updates.`);
