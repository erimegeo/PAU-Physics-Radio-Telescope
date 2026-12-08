import { describe, expect, it } from "vitest";
import type { InstalledPack } from "./api";
import { fetchServerPacks, hasDataUpdate, mergePacks, parsePackFile, type ServerPack } from "./packs";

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

function packFile(header: object, magic = "RTPACK1\n") {
  const json = JSON.stringify(header);
  const padded = json + " ".repeat((8 - ((12 + json.length) % 8)) % 8);
  const body = new TextEncoder().encode(padded);
  const out = new Uint8Array(12 + body.length + 4);
  out.set(new TextEncoder().encode(magic));
  new DataView(out.buffer).setUint32(8, body.length, true);
  out.set(body, 12);
  return out.buffer;
}

describe("parsePackFile", () => {
  it("reads name and version", () => {
    expect(parsePackFile(packFile({ name: "hi4pi-sky", version: 3 }))).toEqual({ name: "hi4pi-sky", version: 3 });
  });
  it("rejects other files", () => {
    expect(() => parsePackFile(new ArrayBuffer(4))).toThrow(/too short/);
    expect(() => parsePackFile(packFile({ name: "a", version: 1 }, "NOTAPACK"))).toThrow(/not a data pack/);
    expect(() => parsePackFile(packFile({ name: "A b", version: 1 }))).toThrow(/name/);
    expect(() => parsePackFile(packFile({ name: "a", version: 0 }))).toThrow(/version/);
    expect(() => parsePackFile(packFile({ name: "a", version: 1 }).slice(0, 14))).toThrow(/truncated/);
    const odd = new Uint8Array(packFile({ name: "a", version: 1 }));
    new DataView(odd.buffer).setUint32(8, new DataView(odd.buffer).getUint32(8, true) - 1, true);
    expect(() => parsePackFile(odd.buffer)).toThrow(/misaligned/);
  });
});
