// Pure helpers of the release scripts.

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function parse(version) {
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`"${version}" is not a semantic version (expected MAJOR.MINOR.PATCH).`);
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

function comparePre(a, b) {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const na = /^\d+$/.test(a[i]);
    const nb = /^\d+$/.test(b[i]);
    if (na && nb) {
      if (Number(a[i]) !== Number(b[i])) return Number(a[i]) - Number(b[i]);
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return 0;
}

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Throws unless `version` is a plain MAJOR.MINOR.PATCH release. Prereleases are refused: the
 * updater and the release list skip GitHub prereleases, so such a version would never reach users.
 */
export function assertReleaseVersion(version) {
  if (RELEASE_VERSION.test(version)) return;
  if (SEMVER.test(version)) {
    throw new Error(`"${version}" is a prerelease or build version; releases use MAJOR.MINOR.PATCH digits only, for example 0.2.0.`);
  }
  throw new Error(`"${version}" is not a release version; releases use MAJOR.MINOR.PATCH digits only, for example 0.2.0.`);
}

/** Semantic version order: negative, zero or positive as a is below, equal to or above b. */
export function compareVersions(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
  }
  return comparePre(pa.pre, pb.pre);
}

/** Replaces `version` in the `[workspace.package]` table of a Cargo manifest. */
export function setWorkspaceVersion(toml, version) {
  const table = /(\[workspace\.package\][^\[]*?\nversion\s*=\s*)"[^"]*"/;
  if (!table.test(toml)) throw new Error("Cargo.toml has no version in [workspace.package].");
  return toml.replace(table, `$1"${version}"`);
}

/** Repository name from a git remote URL (https or ssh form), or null. */
export function repoNameFromRemote(url) {
  const m = /([^/:\s]+?)(?:\.git)?\s*$/.exec(url.trim());
  return m && m[1] ? m[1] : null;
}

/** Version in the `[workspace.package]` table of a Cargo manifest, or null. */
export function workspaceVersion(toml) {
  const m = /\[workspace\.package\][^\[]*?\nversion\s*=\s*"([^"]*)"/.exec(toml);
  return m ? m[1] : null;
}

const UPDATER_PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64"];

const nonEmpty = (value) => typeof value === "string" && value.trim() !== "";

/**
 * Platforms missing from a parsed latest.json. A platform counts as present under its plain key
 * or a bundle-suffixed one such as `windows-x86_64-nsis`, provided that entry has a non-empty
 * `signature` and `url`.
 */
export function missingPlatforms(latest) {
  const platforms = latest?.platforms ?? {};
  const complete = Object.keys(platforms).filter((k) => nonEmpty(platforms[k]?.signature) && nonEmpty(platforms[k]?.url));
  return UPDATER_PLATFORMS.filter((p) => !complete.some((k) => k === p || k.startsWith(`${p}-`)));
}

// Updater keys per release asset, as tauri-action writes them with updaterJsonPreferNsis:
// the plain Windows key takes the NSIS installer, the plain Linux key the AppImage.
const UPDATER_ASSETS = [
  [/_aarch64\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-aarch64-app"]],
  [/_x64\.app\.tar\.gz$/, ["darwin-x86_64", "darwin-x86_64-app"]],
  [/_x64-setup\.exe$/, ["windows-x86_64", "windows-x86_64-nsis"]],
  [/_x64_[A-Za-z-]+\.msi$/, ["windows-x86_64-msi"]],
  [/_amd64\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
  [/_amd64\.deb$/, ["linux-x86_64-deb"]],
  [/\.x86_64\.rpm$/, ["linux-x86_64-rpm"]],
];

/**
 * latest.json for a release, built once after every platform has uploaded its packages, so that
 * the platform builds can run in parallel. `signatures` maps each package's asset name to the
 * content of its `.sig` asset; packages the updater cannot install are ignored.
 */
export function updaterJson({ version, notes, pubDate, baseUrl, signatures }) {
  const platforms = {};
  for (const [name, signature] of Object.entries(signatures)) {
    for (const key of UPDATER_ASSETS.find(([pattern]) => pattern.test(name))?.[1] ?? []) {
      if (platforms[key]) throw new Error(`Two release assets for ${key}: ${new URL(platforms[key].url).pathname} and ${name}.`);
      platforms[key] = { signature, url: `${baseUrl}/${encodeURIComponent(name)}` };
    }
  }
  return { version, notes, pub_date: pubDate, platforms };
}
