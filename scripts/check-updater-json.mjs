// Verifies that latest.json lists every supported platform before a release is published.
//
//   node scripts/check-updater-json.mjs <latest.json>

import { readFileSync } from "node:fs";
import { missingPlatforms } from "./lib/release.mjs";

const latest = JSON.parse(readFileSync(process.argv[2], "utf8"));
const missing = missingPlatforms(latest);
if (missing.length > 0) {
  console.error(`latest.json has no entry for: ${missing.join(", ")}.`);
  process.exit(1);
}
console.log(`latest.json lists version ${latest.version} for all platforms.`);
