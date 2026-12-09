import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
  Channel: class<T> {
    constructor(public onmessage: (message: T) => void) {}
  },
}));

import * as api from "./api";
import fixture from "../../src-tauri/tests/fixtures/installed-pack.json";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("packsDownload", () => {
  it("sends the request and a channel that passes the progress on", async () => {
    const request = { name: "hi4pi-sky", version: 2, sha256: "ab".repeat(32), sizeBytes: 3, url: "https://example.test/x" };
    const progress = vi.fn();
    await api.packsDownload(request, progress);
    const [name, body] = invoke.mock.calls[0];
    expect(name).toBe("packs_download");
    expect(body.request).toEqual(request);
    body.onProgress.onmessage({ received: 1, total: 3 });
    expect(progress).toHaveBeenCalledWith({ received: 1, total: 3 });
  });
});

describe("packsInstallFile", () => {
  it("sends the chosen path, or none so that the app asks for a file", async () => {
    await api.packsInstallFile("/data/hi4pi-sky.rtpack");
    await api.packsInstallFile();
    expect(invoke.mock.calls).toEqual([
      ["packs_install_file", { path: "/data/hi4pi-sky.rtpack" }],
      ["packs_install_file", { path: null }],
    ]);
  });
});

describe("packsDownloadCancel", () => {
  it("names the pack whose download stops", async () => {
    await api.packsDownloadCancel("hi4pi-sky");
    expect(invoke).toHaveBeenCalledWith("packs_download_cancel", { name: "hi4pi-sky" });
  });
});

describe("InstalledPack record", () => {
  // The Rust serialization of an InstalledPack is pinned to this file by a test in packs.rs.
  it("the shared fixture has the shape of the TypeScript type", () => {
    const pack: api.InstalledPack = fixture;
    expect(pack.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof pack.sizeBytes).toBe("number");
    expect(pack.installedAt).toMatch(/Z$/);
    expect(pack.header.grid.nl).toBe(3);
    expect(pack.header.velocity.frame).toBe("LSRK");
    expect(pack.header.resolution.velocityBin).toBe(2);
    expect(pack.header.source.attribution).toBe("");
    expect(Object.keys(pack).sort()).toEqual(
      ["header", "installedAt", "kind", "name", "sha256", "sizeBytes", "version"],
    );
  });
});
