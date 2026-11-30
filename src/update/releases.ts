/** Reading the update manifest and the GitHub release list. */

import { compareVersions } from "./version";

export type ReleaseNote = { version: string; date: string | null; body: string };
export type ReleaseInfo = { notes: ReleaseNote[]; sizeBytes: number | null };

/** The subset of `fetch` that is used, so tests can pass a fake. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** tauri-action may publish bundle-specific keys next to the plain platform key. */
const VARIANT_SUFFIXES = ["", "-app", "-nsis", "-appimage", "-msi", "-deb"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Download URL for `platform` in the `latest.json` content, or null when absent. */
export function platformAssetUrl(rawJson: unknown, platform: string): string | null {
  if (!isRecord(rawJson) || !isRecord(rawJson.platforms)) return null;
  for (const suffix of VARIANT_SUFFIXES) {
    const entry = rawJson.platforms[platform + suffix];
    if (isRecord(entry) && typeof entry.url === "string") return entry.url;
  }
  return null;
}

/** File name of a download URL: last path segment, percent-decoded. */
export function assetNameFromUrl(url: string): string {
  const path = url.split(/[?#]/)[0];
  const last = path.slice(path.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** Size in megabytes with one decimal; 1 MB = 1 000 000 B (decimal, as download sizes are quoted). */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function stripV(tag: string): string {
  return tag.trim().replace(/^v/i, "");
}

/**
 * Whether a GitHub release asset is the update package: by name, or by its download or API URL,
 * since GitHub may store a name differently from the uploaded file (spaces become dots).
 */
function isUpdateAsset(asset: Record<string, unknown>, assetName: string, assetUrl: string | null): boolean {
  if (asset.name === assetName) return true;
  return assetUrl !== null && (asset.browser_download_url === assetUrl || asset.url === assetUrl);
}

/**
 * Release notes for every published release in `(current, latest]`, newest first, and the size of
 * the update package (`assetName`, or the asset at `assetUrl`) in the `latest` release. One GitHub
 * API call; throws on failure so the caller can fall back.
 */
export async function fetchReleaseInfo(
  fetchFn: FetchLike,
  repo: string,
  current: string,
  latest: string,
  assetName: string,
  assetUrl: string | null = null,
): Promise<ReleaseInfo> {
  const response = await fetchFn(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) throw new Error(`GitHub releases request failed with status ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error("GitHub releases response is not a list");

  const notes: ReleaseNote[] = [];
  let sizeBytes: number | null = null;
  for (const item of payload) {
    if (!isRecord(item) || item.draft === true || item.prerelease === true) continue;
    if (typeof item.tag_name !== "string") continue;
    const version = stripV(item.tag_name);
    if (compareVersions(version, current) <= 0 || compareVersions(version, latest) > 0) continue;
    notes.push({
      version,
      date: typeof item.published_at === "string" ? item.published_at : null,
      body: typeof item.body === "string" ? item.body : "",
    });
    if (compareVersions(version, latest) === 0 && Array.isArray(item.assets)) {
      const asset = item.assets.find((a) => isRecord(a) && isUpdateAsset(a, assetName, assetUrl));
      if (isRecord(asset) && typeof asset.size === "number") sizeBytes = asset.size;
    }
  }
  notes.sort((a, b) => compareVersions(b.version, a.version));
  return { notes, sizeBytes };
}
