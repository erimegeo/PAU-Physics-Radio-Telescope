import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";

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
