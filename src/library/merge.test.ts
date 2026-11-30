import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, summaryFromMeta, type ObservationMeta, type SyncState } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import type { LocalObservation } from "../observe/api";
import type { RemoteObservation } from "../records/api";
import { mergeLibrary, mergePages, unsyncedCount } from "./merge";

const SERVER = "https://rt-api.example.org";
/** Merge against the test server. */
const merge = (l: LocalObservation[], page: RemoteObservation[] | null, forLocal: RemoteObservation[] | null) =>
  mergeLibrary(l, page, forLocal, SERVER);

const SYNC: SyncState = { uploadedAt: "2026-11-28T10:00:00Z", ownerId: "u1" };
const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ID_C = "00000000-0000-4000-8000-00000000000c";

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

const INVALID = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "bad pointing", byName: "Grace" };

describe("mergeLibrary", () => {
  it("assigns the three locations", () => {
    const entries = merge(
      [local({ id: ID_A }), local({ id: ID_B })],
      [remote({ id: ID_B }), remote({ id: ID_C })],
      [remote({ id: ID_B })],
    );
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].location).toBe("local");
    expect(by[ID_B].location).toBe("both");
    expect(by[ID_C].location).toBe("cloud");
    expect(by[ID_A].remote).toBeNull();
    expect(by[ID_C].local).toBeNull();
    expect(by[ID_B].local).not.toBeNull();
    expect(by[ID_B].remote).not.toBeNull();
  });

  it("finds an old local observation outside the loaded page through remoteForLocal", () => {
    const entries = merge([local({ id: ID_A })], [], [remote({ id: ID_A })]);
    expect(entries).toHaveLength(1);
    expect(entries[0].location).toBe("both");
  });

  it("dedupes ids present in both cloud lists", () => {
    const r = remote({ id: ID_A });
    const entries = merge([local({ id: ID_A })], [r], [r]);
    expect(entries).toHaveLength(1);
  });

  it("falls back to sync.json when the cloud is unavailable", () => {
    const inv = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "noisy" };
    const entries = merge(
      [local({ id: ID_A }, SYNC), local({ id: ID_B }, { ...SYNC, invalidation: inv }), local({ id: ID_C })],
      null,
      null,
    );
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].location).toBe("both");
    expect(by[ID_A].remote).toBeNull();
    expect(by[ID_A].invalidation).toBeNull();
    expect(by[ID_B].location).toBe("both");
    expect(by[ID_B].invalidation).toEqual({ at: inv.at, reason: "noisy", byName: null });
    expect(by[ID_B].canUpload).toBe(false);
    expect(by[ID_C].location).toBe("local");
  });

  it("treats a synced local observation missing from the cloud as local", () => {
    const entries = merge([local({ id: ID_A }, SYNC)], [], []);
    expect(entries[0].location).toBe("local");
    expect(entries[0].canUpload).toBe(true);
  });

  it("flags differing SHA-256 only when both copies exist", () => {
    const entries = merge(
      [local({ id: ID_A }), local({ id: ID_B }), local({ id: ID_C })],
      [],
      [remote({ id: ID_A, spectraSha256: "b".repeat(64) }), remote({ id: ID_B })],
    );
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].differs).toBe(true);
    expect(by[ID_B].differs).toBe(false);
    expect(by[ID_C].differs).toBe(false);
  });

  it("uses the local summary for both entries and cloud invalidation with byName", () => {
    const entries = merge(
      [local({ id: ID_A, targetName: "local name" })],
      [],
      [remote({ id: ID_A, targetName: "cloud name" }, { invalidation: INVALID })],
    );
    expect(entries[0].summary.targetName).toBe("local name");
    expect(entries[0].invalidation).toEqual({ at: INVALID.at, reason: INVALID.reason, byName: "Grace" });
  });

  it("lets the cloud override a stale invalidation in sync.json", () => {
    const stale = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "old" };
    const entries = merge([local({ id: ID_A }, { ...SYNC, invalidation: stale })], [], [remote({ id: ID_A })]);
    expect(entries[0].invalidation).toBeNull();
    expect(entries[0].canUpload).toBe(false);
  });

  it("blocks download of an invalid cloud-only entry", () => {
    const entries = merge([], [remote({ id: ID_A }, { invalidation: INVALID }), remote({ id: ID_B })], []);
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].canDownload).toBe(false);
    expect(by[ID_B].canDownload).toBe(true);
    expect(by[ID_B].canUpload).toBe(false);
  });

  it("blocks upload of an invalid both-entry", () => {
    const entries = merge([local({ id: ID_A })], [], [remote({ id: ID_A }, { invalidation: INVALID })]);
    expect(entries[0].canUpload).toBe(false);
    expect(entries[0].canDownload).toBe(false);
  });

  it("blocks upload of a local entry whose sync.json still carries an invalidation", () => {
    const inv = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "x" };
    const entries = merge([local({ id: ID_A }, { ...SYNC, invalidation: inv })], [], []);
    expect(entries[0].location).toBe("local");
    expect(entries[0].canUpload).toBe(false);
    expect(unsyncedCount(entries)).toBe(0);
  });

  it("blocks upload of an oversize local entry but still counts it as unsynced", () => {
    const entries = merge(
      [local({ id: ID_A }, null, MAX_UPLOAD_BYTES + 1), local({ id: ID_B }, null, MAX_UPLOAD_BYTES)],
      [],
      [],
    );
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].canUpload).toBe(false);
    expect(by[ID_B].canUpload).toBe(true);
    expect(unsyncedCount(entries)).toBe(2);
  });

  it("sorts by startedAt descending with ties by id", () => {
    const entries = merge(
      [
        local({ id: ID_B, startedAt: "2026-11-27T19:00:00Z" }),
        local({ id: ID_A, startedAt: "2026-11-27T19:00:00Z" }),
        local({ id: "00000000-0000-4000-8000-0000000000d0", startedAt: "2026-11-20T00:00:00Z" }),
      ],
      [remote({ id: ID_C, startedAt: "2026-11-29T00:00:00Z" })],
      [],
    );
    expect(entries.map((e) => e.id)).toEqual([ID_C, ID_A, ID_B, "00000000-0000-4000-8000-0000000000d0"]);
  });

  it("returns an empty list for no input", () => {
    expect(merge([], null, null)).toEqual([]);
  });

  it("takes the cloud row of a local id only from remoteForLocal while it is known", () => {
    // The row was loaded into the page earlier and has since been deleted on the server.
    const stale = remote({ id: ID_A });
    const entries = merge([local({ id: ID_A }, SYNC)], [stale, remote({ id: ID_B })], []);
    const by = Object.fromEntries(entries.map((e) => [e.id, e]));
    expect(by[ID_A].location).toBe("local");
    expect(by[ID_A].remote).toBeNull();
    expect(by[ID_B].location).toBe("cloud");
    expect(entries).toHaveLength(2);
  });

  it("ignores upload marks written for another server", () => {
    const inv = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "noisy" };
    const other: SyncState = { ...SYNC, server: "https://other.example.org", invalidation: inv };
    const offline = mergeLibrary(
      [local({ id: ID_A }, other), local({ id: ID_B }, { ...SYNC, server: SERVER }), local({ id: ID_C }, SYNC)],
      null,
      null,
      SERVER,
    );
    const by = Object.fromEntries(offline.map((e) => [e.id, e]));
    // A foreign mark is no evidence of a copy on this server and carries no invalidation for it.
    expect(by[ID_A].location).toBe("local");
    expect(by[ID_A].invalidation).toBeNull();
    expect(by[ID_A].canUpload).toBe(true);
    expect(by[ID_A].local?.sync).toEqual(other);
    // Marks for this server, and legacy marks without a server, count.
    expect(by[ID_B].location).toBe("both");
    expect(by[ID_C].location).toBe("both");
  });
});

describe("mergePages", () => {
  const at = (id: string, startedAt: string) => remote({ id, startedAt });
  const ids = (rows: RemoteObservation[]) => rows.map((row) => row.summary.id);
  const ID_D = "00000000-0000-4000-8000-00000000000d";
  const ID_E = "00000000-0000-4000-8000-00000000000e";

  it("keeps earlier rows beyond the window of a full first page", () => {
    const first = [at(ID_E, "2026-11-29T00:00:00Z"), at(ID_D, "2026-11-28T00:00:00Z")];
    const previous = [at(ID_D, "2026-11-28T00:00:00Z"), at(ID_C, "2026-11-27T00:00:00Z"), at(ID_B, "2026-11-26T00:00:00Z")];
    expect(ids(mergePages(first, previous, 2))).toEqual([ID_E, ID_D, ID_C, ID_B]);
  });

  it("drops earlier rows inside the window, so rows deleted on the server leave", () => {
    const first = [at(ID_E, "2026-11-29T00:00:00Z"), at(ID_C, "2026-11-27T00:00:00Z")];
    // ID_D lies between the two rows of the new first page, which no longer contains it.
    const previous = [at(ID_E, "2026-11-29T00:00:00Z"), at(ID_D, "2026-11-28T00:00:00Z"), at(ID_B, "2026-11-26T00:00:00Z")];
    expect(ids(mergePages(first, previous, 2))).toEqual([ID_E, ID_C, ID_B]);
  });

  it("breaks ties at the window edge by id in list order (descending)", () => {
    const tie = "2026-11-27T00:00:00Z";
    const first = [at(ID_E, "2026-11-29T00:00:00Z"), at(ID_C, tie)];
    const previous = [at(ID_D, tie), at(ID_B, tie), at(ID_A, "2026-11-20T00:00:00Z")];
    // ID_D sorts before ID_C at the same start time, so it is inside the window; ID_B is after it.
    expect(ids(mergePages(first, previous, 2))).toEqual([ID_E, ID_C, ID_B, ID_A]);
  });

  it("drops every earlier row when the first page is not full", () => {
    const first = [at(ID_E, "2026-11-29T00:00:00Z")];
    const previous = [at(ID_D, "2026-11-28T00:00:00Z"), at(ID_C, "2026-11-01T00:00:00Z")];
    expect(ids(mergePages(first, previous, 2))).toEqual([ID_E]);
    expect(mergePages([], previous, 2)).toEqual([]);
  });

  it("compares start times as instants, not as text", () => {
    const first = [at(ID_E, "2026-11-29T00:00:00+00:00"), at(ID_D, "2026-11-28T03:00:00+03:00")];
    // The same instant as ID_D's start, written in UTC; ID_C < ID_D, so it is after the window.
    const previous = [at(ID_C, "2026-11-28T00:00:00Z")];
    expect(ids(mergePages(first, previous, 2))).toEqual([ID_E, ID_D, ID_C]);
  });
});

describe("unsyncedCount", () => {
  it("counts only valid local-only entries", () => {
    const entries = merge(
      [local({ id: ID_A }), local({ id: ID_B })],
      [remote({ id: ID_C })],
      [remote({ id: ID_B })],
    );
    expect(unsyncedCount(entries)).toBe(1);
  });
});
