import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, summaryFromMeta, toRow, type ObservationMeta, type ObservationRow, type SyncState } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import type { LocalObservation } from "../observe/api";
import type { RemoteObservation } from "../records/api";
import { mergeLibrary } from "./merge";
import { sha256Hex } from "../lib/spectra";
import {
  cloudNotice,
  downloadEntry,
  OFFLINE_NOTICE,
  OperationQueue,
  operationBlock,
  SessionGeneration,
  syncMetadata,
  uploadAll,
  type SyncDeps,
} from "./sync";

const SERVER = "https://rt-api.example.org";
/** Merge against the test server. */
const merge = (l: LocalObservation[], page: RemoteObservation[] | null, forLocal: RemoteObservation[] | null) =>
  mergeLibrary(l, page, forLocal, SERVER);

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ID_C = "00000000-0000-4000-8000-00000000000c";
const SYNC: SyncState = { uploadedAt: "2026-11-28T10:00:00Z", ownerId: "u1" };
const INV = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "bad pointing" };

function local(overrides: Partial<ObservationMeta>, sync: SyncState | null = null, sizeBytes = 1000): LocalObservation {
  return { meta: sampleMeta(overrides), sync, sizeBytes };
}

function remote(overrides: Partial<ObservationMeta>, extra: Partial<RemoteObservation> = {}): RemoteObservation {
  const meta = sampleMeta(overrides);
  return {
    summary: summaryFromMeta(meta),
    createdBy: "u1",
    createdAt: "2026-11-28T10:00:00Z",
    ownerName: "Ada",
    spectraPath: `u1/${meta.id}/spectra.f32le`,
    sha256: meta.spectraSha256,
    invalidation: null,
    ...extra,
  };
}

function fakeDeps(rows: ObservationRow[] = []) {
  const calls: string[] = [];
  const marked: { id: string; sync: SyncState }[] = [];
  const imported: { meta: ObservationMeta; sync: SyncState; bytes: ArrayBuffer }[] = [];
  const texts: { id: string; targetName: string; notes: string }[] = [];
  const bytes = new Float32Array([1, 2, 3]).buffer;
  const deps: SyncDeps = {
    async clearUploaded(id) {
      calls.push(`clear ${id}`);
    },
    async updateText(id, targetName, notes) {
      calls.push(`text ${id}`);
      texts.push({ id, targetName, notes });
    },
    async markUploaded(id, sync) {
      calls.push(`mark ${id}`);
      marked.push({ id, sync });
    },
    async importObservation(meta, sync, data) {
      calls.push(`import ${meta.id}`);
      imported.push({ meta, sync, bytes: data });
    },
    async fetchRow(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async downloadBytes() {
      return bytes;
    },
    upload: {
      async readSpectra() {
        return bytes;
      },
      async fetchRow() {
        return null;
      },
      async uploadFile() {},
      async insertRow() {
        return { conflict: false };
      },
      async markUploaded(id) {
        calls.push(`uploaded ${id}`);
      },
      server: SERVER,
    },
  };
  return { deps, calls, marked, imported, texts, bytes };
}

describe("syncMetadata", () => {
  it("updates only entries whose text or invalidation differ", async () => {
    const f = fakeDeps();
    const same = local({ id: ID_A, targetName: "Same", notes: "n" }, SYNC);
    const changedText = local({ id: ID_B, targetName: "Old", notes: "old" }, SYNC);
    const changedInv = local({ id: ID_C }, SYNC);
    const entries = merge(
      [same, changedText, changedInv],
      null,
      [
        remote({ id: ID_A, targetName: "Same", notes: "n" }),
        remote({ id: ID_B, targetName: "New", notes: "new" }),
        remote({ id: ID_C }, { invalidation: { ...INV, byName: "Grace" } }),
      ],
    );
    const changed = await syncMetadata(f.deps, entries, SERVER);
    expect(changed).toBe(2);
    expect(f.texts).toEqual([{ id: ID_B, targetName: "New", notes: "new" }]);
    expect(f.marked).toEqual([{ id: ID_C, sync: { ...SYNC, invalidation: INV, server: SERVER } }]);
    expect(f.calls.some((c) => c.includes(ID_A))).toBe(false);
  });

  it("removes a stale invalidation from sync.json and keeps uploadedAt and ownerId", async () => {
    const f = fakeDeps();
    const entries = merge([local({ id: ID_A }, { ...SYNC, invalidation: INV })], null, [remote({ id: ID_A })]);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(1);
    expect(f.marked).toEqual([
      { id: ID_A, sync: { uploadedAt: SYNC.uploadedAt, ownerId: SYNC.ownerId, invalidation: null, server: SERVER } },
    ]);
  });

  it("writes a mark from the cloud row for an unmarked local copy", async () => {
    const f = fakeDeps();
    const entries = merge(
      [local({ id: ID_A })],
      null,
      [remote({ id: ID_A }, { createdBy: "u7", createdAt: "2026-11-20T00:00:00Z", invalidation: { ...INV, byName: "Grace" } })],
    );
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(1);
    expect(f.marked).toEqual([
      { id: ID_A, sync: { uploadedAt: "2026-11-20T00:00:00Z", ownerId: "u7", invalidation: INV, server: SERVER } },
    ]);
  });

  it("neither clears nor rewrites a mark written for another server", async () => {
    const f = fakeDeps();
    const other: SyncState = { ...SYNC, server: "https://other.example.org", invalidation: INV };
    const entries = merge(
      [local({ id: ID_A }, other), local({ id: ID_B, targetName: "Old" }, other)],
      null,
      [remote({ id: ID_B, targetName: "New" })],
    );
    expect(entries.map((e) => e.location)).toEqual(["local", "both"]);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(1);
    // Only the cloud text is applied; the foreign marks stay.
    expect(f.calls).toEqual([`text ${ID_B}`]);
  });

  it("clears a mark written for this server and a legacy mark without server", async () => {
    const f = fakeDeps();
    const entries = merge([local({ id: ID_A }, { ...SYNC, server: SERVER }), local({ id: ID_B }, SYNC)], [], []);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(2);
    expect(f.calls.sort()).toEqual([`clear ${ID_A}`, `clear ${ID_B}`].sort());
  });

  it("clears the mark of an entry with no cloud row", async () => {
    const f = fakeDeps();
    const entries = merge([local({ id: ID_A }, SYNC), local({ id: ID_B })], [], []);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(1);
    expect(f.calls).toEqual([`clear ${ID_A}`]);
  });

  it("clears the mark when the row is deleted on the server but still in the loaded page", async () => {
    const f = fakeDeps();
    const entries = merge([local({ id: ID_A }, SYNC)], [remote({ id: ID_A })], []);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(1);
    expect(f.calls).toEqual([`clear ${ID_A}`]);
  });

  it("does nothing while the cloud is unreachable", async () => {
    const f = fakeDeps();
    const entries = merge([local({ id: ID_A }, SYNC)], null, null);
    expect(await syncMetadata(f.deps, entries, SERVER)).toBe(0);
    expect(f.calls).toEqual([]);
  });

  it("continues after a failing entry", async () => {
    const f = fakeDeps();
    const failing: SyncDeps = {
      ...f.deps,
      async updateText(id) {
        if (id === ID_A) throw new Error("disk");
      },
      markUploaded: f.deps.markUploaded,
    };
    const entries = merge(
      [local({ id: ID_A, targetName: "x" }, SYNC), local({ id: ID_B, targetName: "y" }, SYNC)],
      null,
      [remote({ id: ID_A, targetName: "z" }), remote({ id: ID_B, targetName: "w" })],
    );
    expect(await syncMetadata(failing, entries, SERVER)).toBe(1);
  });
});

describe("downloadEntry", () => {
  it("imports the verified file with the expected sync state", async () => {
    const meta = sampleMeta({ id: ID_C, targetName: "Cloud" });
    const row = toRow(meta, "u1");
    const f = fakeDeps([row]);
    const entry = merge([], [remote({ id: ID_C, targetName: "Cloud" }, { createdBy: "u7", createdAt: "2026-11-20T00:00:00Z" })], null)[0];
    await downloadEntry(f.deps, entry, SERVER);
    expect(f.imported).toHaveLength(1);
    expect(f.imported[0].sync).toEqual({ uploadedAt: "2026-11-20T00:00:00Z", ownerId: "u7", invalidation: null, server: SERVER });
    expect(f.imported[0].meta.id).toBe(ID_C);
    expect(f.imported[0].meta.targetName).toBe("Cloud");
    expect(f.imported[0].bytes).toBe(f.bytes);
  });

  it("rejects when the row no longer exists", async () => {
    const f = fakeDeps([]);
    const entry = merge([], [remote({ id: ID_C })], null)[0];
    await expect(downloadEntry(f.deps, entry, SERVER)).rejects.toThrow(/no longer/);
    expect(f.imported).toHaveLength(0);
  });
});

describe("uploadAll", () => {
  it("continues after a failure and reports counts", async () => {
    const f = fakeDeps();
    // 3 spectra of 4 channels, as in `sampleMeta`.
    const bytes = new Float32Array(12).fill(150).buffer;
    const digest = await sha256Hex(bytes);
    const entries = merge(
      [
        local({ id: ID_A, spectraSha256: "bad" }),
        local({ id: ID_B, spectraSha256: digest }),
        local({ id: ID_C }, null, MAX_UPLOAD_BYTES + 1),
      ],
      null,
      [],
    );
    const progress: [number, number][] = [];
    const result = await uploadAll(
      { ...f.deps, upload: { ...f.deps.upload, readSpectra: async () => bytes } },
      entries,
      "u1",
      (done, total) => progress.push([done, total]),
    );
    expect(result).toEqual({ uploaded: 1, failed: 1, skippedOversize: 1 });
    expect(f.calls).toEqual([`uploaded ${ID_B}`]);
    expect(progress.at(-1)).toEqual([2, 2]);
  });
});

describe("cloudNotice", () => {
  it("reports a failed fetch as offline", () => {
    expect(cloudNotice(new TypeError("Failed to fetch"))).toBe(OFFLINE_NOTICE);
    expect(cloudNotice(new TypeError("Load failed"))).toBe(OFFLINE_NOTICE);
    // supabase-js wraps a failed fetch in an error with an empty code.
    expect(cloudNotice({ message: "TypeError: Load failed", details: "", hint: "", code: "" })).toBe(OFFLINE_NOTICE);
    expect(OFFLINE_NOTICE).toBe("Offline: showing observations on this computer.");
  });

  it("reports an error answered by the server with its code and message", () => {
    expect(cloudNotice({ code: "42703", message: "column observations.invalidated_at does not exist" })).toBe(
      "The server rejected the request (42703): column observations.invalidated_at does not exist",
    );
    expect(cloudNotice({ code: "PGRST301", message: "JWT expired" })).toBe("The server rejected the request (PGRST301): JWT expired");
    expect(cloudNotice({ code: "42501", message: "permission denied for table observations" })).toMatch(/\(42501\)/);
  });
});

describe("OperationQueue", () => {
  it("runs a sync requested during an operation after it, and coalesces repeats", async () => {
    const queue = new OperationQueue();
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const op = queue.run(async () => {
      log.push("upload start");
      await gate;
      log.push("upload end");
    });
    const syncs = [queue.requestSync(async () => void log.push("sync")), queue.requestSync(async () => void log.push("sync"))];
    await Promise.resolve();
    expect(log).toEqual(["upload start"]);
    release();
    await Promise.all([op, ...syncs]);
    expect(log).toEqual(["upload start", "upload end", "sync"]);
  });

  it("keeps running after a failed operation", async () => {
    const queue = new OperationQueue();
    await expect(queue.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await queue.run(async () => 5)).toBe(5);
  });
});

describe("operationBlock", () => {
  it("allows download of a valid cloud entry and upload of a valid local entry", () => {
    const [cloud] = merge([], [remote({ id: ID_A })], null);
    const [mine] = merge([local({ id: ID_B })], null, []);
    expect(operationBlock(cloud, "download")).toBeNull();
    expect(operationBlock(mine, "upload")).toBeNull();
  });

  it("blocks invalidated, already local and oversize entries", () => {
    const [invalid] = merge([], [remote({ id: ID_A }, { invalidation: { ...INV, byName: "Grace" } })], null);
    const [both] = merge([local({ id: ID_B })], [remote({ id: ID_B })], [remote({ id: ID_B })]);
    const [big] = merge([local({ id: ID_C }, null, MAX_UPLOAD_BYTES + 1)], null, []);
    expect(operationBlock(invalid, "download")).toMatch(/invalidated/);
    expect(operationBlock(both, "download")).not.toBeNull();
    expect(operationBlock(both, "upload")).not.toBeNull();
    expect(operationBlock(big, "upload")).toMatch(/50 MB/);
  });
});

describe("SessionGeneration", () => {
  it("invalidates tokens taken before a bump", () => {
    const generation = new SessionGeneration();
    const before = generation.token();
    expect(generation.isCurrent(before)).toBe(true);
    generation.bump();
    expect(generation.isCurrent(before)).toBe(false);
    expect(generation.isCurrent(generation.token())).toBe(true);
  });
});
