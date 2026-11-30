import { describe, expect, it, vi } from "vitest";
import { assetNameFromUrl, fetchReleaseInfo, formatMegabytes, platformAssetUrl, type FetchLike } from "./releases";

function manifest(platforms: Record<string, string>) {
  return {
    version: "1.2.0",
    platforms: Object.fromEntries(
      Object.entries(platforms).map(([k, url]) => [k, { signature: "sig", url }]),
    ),
  };
}

describe("platformAssetUrl", () => {
  it("prefers the exact key", () => {
    const raw = manifest({
      "darwin-aarch64": "https://x/exact.tar.gz",
      "darwin-aarch64-app": "https://x/app.tar.gz",
    });
    expect(platformAssetUrl(raw, "darwin-aarch64")).toBe("https://x/exact.tar.gz");
  });

  it("falls back to -app, -nsis, -appimage, -msi, -deb in that order", () => {
    expect(
      platformAssetUrl(manifest({ "darwin-aarch64-app": "https://x/a" }), "darwin-aarch64"),
    ).toBe("https://x/a");
    expect(
      platformAssetUrl(
        manifest({ "windows-x86_64-msi": "https://x/m", "windows-x86_64-nsis": "https://x/n" }),
        "windows-x86_64",
      ),
    ).toBe("https://x/n");
    expect(
      platformAssetUrl(
        manifest({ "linux-x86_64-deb": "https://x/d", "linux-x86_64-appimage": "https://x/i" }),
        "linux-x86_64",
      ),
    ).toBe("https://x/i");
    expect(
      platformAssetUrl(manifest({ "linux-x86_64-deb": "https://x/d" }), "linux-x86_64"),
    ).toBe("https://x/d");
  });

  it("returns null when the platform is missing or the JSON is malformed", () => {
    expect(platformAssetUrl(manifest({ "linux-x86_64": "https://x/l" }), "darwin-aarch64")).toBeNull();
    expect(platformAssetUrl(null, "linux-x86_64")).toBeNull();
    expect(platformAssetUrl({ platforms: { "linux-x86_64": {} } }, "linux-x86_64")).toBeNull();
  });
});

const releases = [
  {
    tag_name: "v1.3.0",
    published_at: "2026-03-01T00:00:00Z",
    body: "latest notes",
    draft: false,
    prerelease: false,
    assets: [
      { name: "app_1.3.0_aarch64.app.tar.gz", size: 12_345_678 },
      { name: "other.dmg", size: 1 },
    ],
  },
  { tag_name: "v1.4.0", published_at: "2026-04-01T00:00:00Z", body: "draft", draft: true, prerelease: false, assets: [] },
  { tag_name: "v1.3.1-rc.1", published_at: "2026-03-05T00:00:00Z", body: "pre", draft: false, prerelease: true, assets: [] },
  { tag_name: "v1.2.5", published_at: "2026-02-10T00:00:00Z", body: "inner draft", draft: true, prerelease: false, assets: [] },
  { tag_name: "v1.2.6", published_at: "2026-02-11T00:00:00Z", body: "inner prerelease", draft: false, prerelease: true, assets: [] },
  { tag_name: "v1.1.0", published_at: "2026-01-01T00:00:00Z", body: "middle", draft: false, prerelease: false, assets: [] },
  { tag_name: "1.2.0", published_at: "2026-02-01T00:00:00Z", body: "no v prefix", draft: false, prerelease: false, assets: [] },
  { tag_name: "v1.0.0", published_at: "2025-12-01T00:00:00Z", body: "current", draft: false, prerelease: false, assets: [] },
  { tag_name: "v1.5.0", published_at: null, body: null, draft: false, prerelease: false, assets: [] },
];

function fakeFetch(status: number, payload: unknown) {
  return vi.fn<FetchLike>(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }));
}

describe("fetchReleaseInfo", () => {
  it("keeps current < version <= latest, newest first, and reads the asset size", async () => {
    const fetchFn = fakeFetch(200, releases);
    const info = await fetchReleaseInfo(fetchFn, "owner/repo", "1.0.0", "1.3.0", "app_1.3.0_aarch64.app.tar.gz");
    // The draft 1.2.5 and the prerelease 1.2.6 lie inside the range and must still be dropped.
    expect(info.notes.map((n) => n.version)).toEqual(["1.3.0", "1.2.0", "1.1.0"]);
    expect(info.notes[0]).toEqual({ version: "1.3.0", date: "2026-03-01T00:00:00Z", body: "latest notes" });
    expect(info.sizeBytes).toBe(12_345_678);
  });

  it("calls the releases endpoint once with the GitHub headers and no auth", async () => {
    const fetchFn = fakeFetch(200, []);
    await fetchReleaseInfo(fetchFn, "owner/repo", "1.0.0", "1.3.0", "x");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/owner/repo/releases?per_page=30");
    expect(init.headers).toEqual({
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    });
  });

  it("finds the asset by its download URL when the stored name differs", async () => {
    // GitHub stores "PAU Radio Telescope_1.3.0_x64-setup.exe" as "PAU.Radio.Telescope_1.3.0_x64-setup.exe".
    const url = "https://github.com/o/r/releases/download/v1.3.0/PAU%20Radio%20Telescope_1.3.0_x64-setup.exe";
    const payload = [
      {
        tag_name: "v1.3.0",
        published_at: null,
        body: "",
        draft: false,
        prerelease: false,
        assets: [
          { name: "other.exe", size: 1, url: "https://api.github.com/repos/o/r/releases/assets/1", browser_download_url: "https://github.com/o/r/releases/download/v1.3.0/other.exe" },
          { name: "PAU.Radio.Telescope_1.3.0_x64-setup.exe", size: 7_000_000, url: "https://api.github.com/repos/o/r/releases/assets/2", browser_download_url: url },
        ],
      },
    ];
    const info = await fetchReleaseInfo(fakeFetch(200, payload), "o/r", "1.0.0", "1.3.0", assetNameFromUrl(url), url);
    expect(info.sizeBytes).toBe(7_000_000);
  });

  it("also matches the API URL of the asset", async () => {
    const api = "https://api.github.com/repos/o/r/releases/assets/9";
    const payload = [
      { tag_name: "v1.3.0", published_at: null, body: "", draft: false, prerelease: false, assets: [{ name: "x", size: 5, url: api }] },
    ];
    const info = await fetchReleaseInfo(fakeFetch(200, payload), "o/r", "1.0.0", "1.3.0", "y", api);
    expect(info.sizeBytes).toBe(5);
  });

  it("returns a null size when the asset is absent, and null date and empty body when missing", async () => {
    const info = await fetchReleaseInfo(fakeFetch(200, releases), "o/r", "1.4.0", "1.5.0", "nope");
    expect(info.sizeBytes).toBeNull();
    expect(info.notes).toEqual([{ version: "1.5.0", date: null, body: "" }]);
  });

  it("throws on an HTTP error", async () => {
    await expect(fetchReleaseInfo(fakeFetch(403, {}), "o/r", "1.0.0", "1.3.0", "x")).rejects.toThrow(/403/);
  });

  it("throws when the payload is not a list", async () => {
    await expect(fetchReleaseInfo(fakeFetch(200, { message: "x" }), "o/r", "1.0.0", "1.3.0", "x")).rejects.toThrow();
  });
});

describe("formatMegabytes", () => {
  it("uses decimal megabytes with one decimal", () => {
    expect(formatMegabytes(12_345_678)).toBe("12.3 MB");
    expect(formatMegabytes(0)).toBe("0.0 MB");
  });
});

describe("assetNameFromUrl", () => {
  it("takes the last path segment", () => {
    expect(assetNameFromUrl("https://github.com/o/r/releases/download/v1/app.tar.gz")).toBe("app.tar.gz");
  });

  it("percent-decodes the name", () => {
    expect(assetNameFromUrl("https://x/d/PAU%20Radio%20Telescope_1.0.0_x64-setup.exe")).toBe(
      "PAU Radio Telescope_1.0.0_x64-setup.exe",
    );
  });

  it("reads the name from a URL pinned to the release tag", () => {
    expect(
      assetNameFromUrl("https://github.com/o/r/releases/download/v0.2.0/PAU%20Radio%20Telescope_0.2.0_aarch64.app.tar.gz"),
    ).toBe("PAU Radio Telescope_0.2.0_aarch64.app.tar.gz");
  });

  it("strips query and fragment", () => {
    expect(assetNameFromUrl("https://x/d/app.zip?token=1#frag")).toBe("app.zip");
  });

  it("returns the raw segment when the escape is malformed", () => {
    expect(assetNameFromUrl("https://x/d/bad%ZZname.zip")).toBe("bad%ZZname.zip");
  });
});
