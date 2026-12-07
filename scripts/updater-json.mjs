// Writes latest.json from the signatures the platform builds uploaded to the draft release.
//
//   node scripts/updater-json.mjs <tag> <dir with the .sig assets> <out.json>
//
// The notes are the CHANGELOG.md section of the version, as in the release body.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogSection } from "./lib/changelog.mjs";
import { updaterJson } from "./lib/release.mjs";

const [tag, sigDir, out] = process.argv.slice(2);
const version = tag.replace(/^v/, "");
const signatures = Object.fromEntries(
  readdirSync(sigDir)
    .filter((name) => name.endsWith(".sig"))
    .map((name) => [name.slice(0, -".sig".length), readFileSync(join(sigDir, name), "utf8")]),
);
const notes = changelogSection(readFileSync(fileURLToPath(new URL("../CHANGELOG.md", import.meta.url)), "utf8"), version);
if (notes === null) {
  console.error(`CHANGELOG.md has no "## [${version}]" section for tag "${tag}".`);
  process.exit(1);
}
const json = updaterJson({
  version,
  notes,
  pubDate: new Date().toISOString(),
  baseUrl: `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${tag}`,
  signatures,
});
writeFileSync(out, `${JSON.stringify(json, null, 2)}\n`);
console.log(`Wrote latest.json for ${version} with ${Object.keys(json.platforms).length} entries.`);
