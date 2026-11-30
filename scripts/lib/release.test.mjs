import { describe, expect, it } from "vitest";
import {
  assertReleaseVersion,
  compareVersions,
  missingPlatforms,
  repoNameFromRemote,
  setWorkspaceVersion,
  workspaceVersion,
} from "./release.mjs";

describe("compareVersions", () => {
  it("orders numerically, not lexically", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
  });

  it("ranks a prerelease below its release", () => {
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
  });

  it("rejects malformed versions", () => {
    expect(() => compareVersions("v1.0", "1.0.0")).toThrow(/semantic version/);
  });
});

describe("assertReleaseVersion", () => {
  it("accepts plain MAJOR.MINOR.PATCH versions", () => {
    expect(() => assertReleaseVersion("0.2.0")).not.toThrow();
    expect(() => assertReleaseVersion("10.20.30")).not.toThrow();
  });

  it.each(["0.2.0-rc.1", "1.0.0-beta", "1.0.0+build.5", "v1.0.0", "1.0", "1.0.0.0", ""])("rejects %j", (version) => {
    expect(() => assertReleaseVersion(version)).toThrow(/MAJOR\.MINOR\.PATCH/);
  });

  it("names prereleases as such", () => {
    expect(() => assertReleaseVersion("0.2.0-rc.1")).toThrow(/[Pp]rerelease/);
  });
});

describe("setWorkspaceVersion", () => {
  const toml = `[workspace]\nmembers = []\n\n[workspace.package]\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\nversion = "9"\n`;

  it("changes only the workspace package version", () => {
    const out = setWorkspaceVersion(toml, "0.2.0");
    expect(out).toContain('[workspace.package]\nversion = "0.2.0"');
    expect(out).toContain('[dependencies]\nversion = "9"');
  });

  it("throws when the table is absent", () => {
    expect(() => setWorkspaceVersion("[package]\nversion = \"1\"\n", "0.2.0")).toThrow(/workspace\.package/);
  });
});

describe("repoNameFromRemote", () => {
  it("parses https and ssh remotes", () => {
    expect(repoNameFromRemote("https://github.com/o/Some-Repo.git")).toBe("Some-Repo");
    expect(repoNameFromRemote("git@github.com:o/Some-Repo.git\n")).toBe("Some-Repo");
    expect(repoNameFromRemote("https://github.com/o/plain")).toBe("plain");
  });

  it("returns null for an empty value", () => {
    expect(repoNameFromRemote("")).toBeNull();
  });
});

describe("workspaceVersion", () => {
  it("reads the workspace package version only", () => {
    const toml = '[workspace.package]\nversion = "0.3.1"\n\n[dependencies]\nversion = "9"\n';
    expect(workspaceVersion(toml)).toBe("0.3.1");
    expect(workspaceVersion('[package]\nversion = "1"\n')).toBeNull();
  });
});

describe("missingPlatforms", () => {
  const entry = { signature: "s", url: "u" };
  it("accepts plain and bundle-suffixed keys", () => {
    const platforms = {
      "darwin-aarch64": entry,
      "darwin-aarch64-app": entry,
      "darwin-x86_64-app": entry,
      "windows-x86_64-nsis": entry,
      "linux-x86_64-appimage": entry,
    };
    expect(missingPlatforms({ platforms })).toEqual([]);
  });

  it("lists what is absent", () => {
    expect(missingPlatforms({ platforms: { "darwin-aarch64": entry, "windows-x86_64": entry } })).toEqual([
      "darwin-x86_64",
      "linux-x86_64",
    ]);
    expect(missingPlatforms({})).toHaveLength(4);
  });

  it("counts an entry without a non-empty signature and URL as missing", () => {
    const full = {
      "darwin-aarch64": entry,
      "darwin-x86_64": entry,
      "windows-x86_64": entry,
      "linux-x86_64": entry,
    };
    expect(missingPlatforms({ platforms: { ...full, "darwin-x86_64": { signature: "", url: "u" } } })).toEqual(["darwin-x86_64"]);
    expect(missingPlatforms({ platforms: { ...full, "windows-x86_64": { signature: "s" } } })).toEqual(["windows-x86_64"]);
    expect(missingPlatforms({ platforms: { ...full, "linux-x86_64": { signature: "s", url: 5 } } })).toEqual(["linux-x86_64"]);
    expect(missingPlatforms({ platforms: { ...full, "darwin-aarch64": null } })).toEqual(["darwin-aarch64"]);
  });

  it("accepts a platform when one of its bundle keys is complete", () => {
    const platforms = {
      "darwin-aarch64": entry,
      "darwin-x86_64": entry,
      "windows-x86_64": { signature: "", url: "" },
      "windows-x86_64-nsis": entry,
      "linux-x86_64": entry,
    };
    expect(missingPlatforms({ platforms })).toEqual([]);
  });

  it("does not confuse architectures sharing a prefix", () => {
    expect(missingPlatforms({ platforms: { "linux-x86_64v2": entry } })).toContain("linux-x86_64");
  });
});
