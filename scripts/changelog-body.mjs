// Writes the CHANGELOG section of a release tag to a file (default release-notes.md), for the
// release body in .github/workflows/release.yml. Fails if the section is missing or invalid.
//
//   node scripts/changelog-body.mjs v0.2.0 [output-file]

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changelogSection, checkSection } from "./lib/changelog.mjs";

const tag = process.argv[2] ?? "";
const output = process.argv[3] ?? "release-notes.md";
const version = tag.replace(/^v/, "");
const text = readFileSync(fileURLToPath(new URL("../CHANGELOG.md", import.meta.url)), "utf8");
const section = version ? changelogSection(text, version) : null;

if (section === null) {
  console.error(`CHANGELOG.md has no "## [${version}]" section for tag "${tag}".`);
  process.exit(1);
}
const problems = checkSection(section);
if (problems.length > 0) {
  console.error(`CHANGELOG.md section [${version}]: ${problems.join(" ")}`);
  process.exit(1);
}
writeFileSync(output, `${section}\n`);
console.log(`Wrote the notes for ${version} to ${output}.`);
