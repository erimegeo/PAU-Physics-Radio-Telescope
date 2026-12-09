import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  Channel: class<T> {
    constructor(public onmessage: (message: T) => void) {}
  },
}));

import type { InstalledPack } from "./api";
import { downloadPack, fetchServerPacks, hasDataUpdate, mergePacks, type ServerPack } from "./packs";

const installed = (name: string, version: number, sha256 = "h") => ({ name, version, sha256 }) as InstalledPack;
const server = (name: string, version: number, sha256 = "h") => ({ name, version, sha256 }) as ServerPack;

describe("mergePacks", () => {
  it("classifies the four cases", () => {
    const rows = mergePacks(
      [installed("a", 1), installed("b", 1), installed("c", 2)],
      [server("a", 1), server("b", 2), server("d", 1)],
    );
    expect(rows.map((r) => [r.name, r.status])).toEqual([
      ["a", "upToDate"],
      ["b", "update"],
      ["c", "localOnly"],
      ["d", "serverOnly"],
    ]);
  });
  it("marks a lower server version or equal version with other content as differing", () => {
    expect(mergePacks([installed("a", 3)], [server("a", 2)])[0].status).toBe("differs");
    expect(mergePacks([installed("a", 2, "x")], [server("a", 2, "y")])[0].status).toBe("differs");
    expect(hasDataUpdate(mergePacks([installed("a", 3)], [server("a", 2)]))).toBe(false);
  });
});

describe("hasDataUpdate", () => {
  it("is true only for a higher server version of an installed pack", () => {
    expect(hasDataUpdate(mergePacks([installed("a", 1)], [server("a", 2)]))).toBe(true);
    expect(hasDataUpdate(mergePacks([], [server("a", 2)]))).toBe(false);
    expect(hasDataUpdate(mergePacks([installed("a", 2)], [server("a", 2)]))).toBe(false);
    expect(hasDataUpdate(mergePacks([installed("a", 2)], []))).toBe(false);
  });
});

function clientReturning(outcome: { data?: unknown; error?: unknown; throws?: unknown }) {
  const query = {
    select: () => query,
    eq: () => (outcome.throws ? Promise.reject(outcome.throws) : Promise.resolve({ data: outcome.data ?? null, error: outcome.error ?? null })),
  };
  return { from: () => query } as never;
}

describe("fetchServerPacks", () => {
  it("maps rows", async () => {
    const row = { name: "a", version: 2, kind: "hi-cube", header: {}, license: "l", attribution: "x", size_bytes: 5, sha256: "h", storage_path: "a/v2.rtpack" };
    const [pack] = await fetchServerPacks(clientReturning({ data: [row] }));
    expect(pack).toMatchObject({ name: "a", sizeBytes: 5, storagePath: "a/v2.rtpack" });
  });
  it("is silently empty without the table", async () => {
    expect(await fetchServerPacks(clientReturning({ error: { code: "42P01", message: "x" } }))).toEqual([]);
  });
  it("is silently empty when PostgREST 13+ reports the table missing", async () => {
    expect(await fetchServerPacks(clientReturning({ error: { code: "PGRST205", message: "Could not find the table" } }))).toEqual([]);
  });
  it("is silently empty offline", async () => {
    expect(await fetchServerPacks(clientReturning({ throws: new TypeError("Failed to fetch") }))).toEqual([]);
    expect(await fetchServerPacks(clientReturning({ error: { message: "Failed to fetch" } }))).toEqual([]);
  });
  it("throws other errors", async () => {
    await expect(fetchServerPacks(clientReturning({ error: { code: "42501", message: "denied" } }))).rejects.toBeDefined();
  });
});

describe("downloadPack", () => {
  const remote = { name: "hi4pi-sky", version: 2, sha256: "ab".repeat(32), sizeBytes: 1000, storagePath: "hi4pi-sky/v2.rtpack" } as ServerPack;
  const signing = vi.fn();
  const client = { storage: { from: (bucket: string) => ({ createSignedUrl: (path: string, s: number) => signing(bucket, path, s) }) } } as never;

  beforeEach(() => {
    invoke.mockReset();
    signing.mockReset();
    signing.mockResolvedValue({ data: { signedUrl: "https://example.test/signed?token=t" }, error: null });
  });

  it("downloads through a signed URL with the server's name, version, checksum and size", async () => {
    invoke.mockResolvedValue({ name: "hi4pi-sky" });
    await downloadPack(client, remote, () => undefined);
    expect(signing).toHaveBeenCalledWith("data-packs", "hi4pi-sky/v2.rtpack", 3600);
    const [name, body] = invoke.mock.calls[0];
    expect(name).toBe("packs_download");
    expect(body.request).toEqual({ name: "hi4pi-sky", version: 2, sha256: "ab".repeat(32), sizeBytes: 1000, url: "https://example.test/signed?token=t" });
  });

  it("reports the progress as a percentage, then the install", async () => {
    const texts: string[] = [];
    invoke.mockImplementation(async (_name: string, body: { onProgress: { onmessage: (p: unknown) => void } }) => {
      body.onProgress.onmessage({ received: 425, total: 1000 });
      body.onProgress.onmessage({ received: 1000, total: 1000 });
    });
    await downloadPack(client, remote, (text) => texts.push(text));
    expect(texts).toEqual(["Downloading… 42 %", "Installing…"]);
  });

  it("returns null for a cancelled download", async () => {
    invoke.mockResolvedValue(null);
    expect(await downloadPack(client, remote, () => undefined)).toBeNull();
  });

  it("fails without a signed URL and downloads nothing", async () => {
    signing.mockResolvedValue({ data: null, error: new Error("Object not found") });
    await expect(downloadPack(client, remote, () => undefined)).rejects.toThrow("Object not found");
    expect(invoke).not.toHaveBeenCalled();
  });
});
