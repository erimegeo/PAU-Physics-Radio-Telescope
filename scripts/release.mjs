// Prepares a release: checks the CHANGELOG section, sets the version everywhere and prints the
// git commands to publish it. It runs no git command.
//
//   pnpm release 0.2.0             apply
//   pnpm release 0.2.0 --dry-run   print the planned edits and write nothing
//
// The version lives in package.json (read by src-tauri/tauri.conf.json) and in the Cargo
// [workspace.package] table, which this script keeps equal.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changelogSection, checkSection } from "./lib/changelog.mjs";
import { assertReleaseVersion, compareVersions, setWorkspaceVersion, workspaceVersion } from "./lib/release.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const path = (name) => `${root}${name}`;
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const version = args.find((a) => !a.startsWith("--"));

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

if (!version) fail("usage: pnpm release <version> [--dry-run]");

try {
  assertReleaseVersion(version);
  const pkgText = readFileSync(path("package.json"), "utf8");
  const current = JSON.parse(pkgText).version;
  if (compareVersions(version, current) <= 0) {
    fail(`version ${version} is not greater than the current version ${current}.`);
  }

  const section = changelogSection(readFileSync(path("CHANGELOG.md"), "utf8"), version);
  if (section === null) fail(`CHANGELOG.md has no "## [${version}]" section. Write it first.`);
  const problems = checkSection(section);
  if (problems.length > 0) fail(`CHANGELOG.md section [${version}]:\n  ${problems.join("\n  ")}`);

  const cargoText = readFileSync(path("Cargo.toml"), "utf8");
  const newPkg = pkgText.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
  const newCargo = setWorkspaceVersion(cargoText, version);

  if (dryRun) {
    console.log(`Dry run: nothing is written.`);
    console.log(`  package.json              version ${current} -> ${version}`);
    console.log(`  Cargo.toml                [workspace.package] version ${workspaceVersion(cargoText)} -> ${version}`);
    console.log(`  Cargo.lock                refreshed with: cargo update --workspace --offline`);
  } else {
    // Remember every file that is about to change so a failure leaves the tree as it was.
    const originals = new Map(["package.json", "Cargo.toml", "Cargo.lock"].map((f) => [f, readFileSync(path(f), "utf8")]));
    const restore = () => {
      for (const [file, text] of originals) writeFileSync(path(file), text);
    };
    try {
      writeFileSync(path("package.json"), newPkg);
      writeFileSync(path("Cargo.toml"), newCargo);
      const cargo = spawnSync("cargo", ["update", "--workspace", "--offline"], { cwd: root, stdio: "inherit" });
      if (cargo.status !== 0) throw new Error("cargo update failed; Cargo.lock was not refreshed.");
    } catch (error) {
      restore();
      fail(`${error.message} All files were restored.`);
    }
    console.log(`Version set to ${version} in package.json, Cargo.toml and Cargo.lock.`);
  }

  console.log("\nThen publish it (this script runs none of these):\n");
  console.log(`  git add package.json Cargo.toml Cargo.lock CHANGELOG.md`);
  console.log(`  git commit -m "Release ${version}"`);
  console.log(`  git tag -a v${version} -m "Release ${version}"`);
  console.log(`  git push origin HEAD v${version}`);
} catch (error) {
  fail(error.message);
}
