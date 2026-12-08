import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";
import fixture from "../../src-tauri/tests/fixtures/installed-pack.json";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("packsInstall", () => {
  it("sends the bytes as an ArrayBuffer body and the request in the x-pack header", async () => {
    const request = { name: "hi4pi-sky", version: 2, sha256: "ab".repeat(32) };
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await api.packsInstall(request, bytes);
    const [name, body, options] = invoke.mock.calls[0];
    expect(name).toBe("packs_install");
    expect(body).toBe(bytes);
    const header = options.headers["x-pack"] as string;
    expect(header).toMatch(/^[A-Za-z0-9\-_.!~*'()%]*$/);
    expect(JSON.parse(decodeURIComponent(header))).toEqual(request);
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
