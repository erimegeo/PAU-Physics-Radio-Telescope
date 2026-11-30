import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, type ObservationMeta, type ObservationRow, type SyncState } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import { sha256Hex } from "../lib/spectra";
import { sendObservation, type UploadDeps } from "./upload";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-27T20:00:00.000Z");
const SERVER = "https://rt-api.example.org";

function fileBytes(seed = 1): ArrayBuffer {
  return new Float32Array(Array.from({ length: 12 }, (_, index) => 150 + index * seed)).buffer;
}

async function metaFor(bytes: ArrayBuffer): Promise<ObservationMeta> {
  return sampleMeta({ spectraSha256: await sha256Hex(bytes) });
}

type Server = { rows: Map<string, { createdBy: string; sha256: string }>; files: Map<string, ArrayBuffer> };

/** Fake server and local folder; calls are logged in order. */
function fakes(bytes: ArrayBuffer, server: Server = { rows: new Map(), files: new Map() }) {
  const calls: string[] = [];
  const marked: { id: string; sync: SyncState }[] = [];
  const inserted: ObservationRow[] = [];
  const deps: UploadDeps = {
    async readSpectra(id) {
      calls.push(`read ${id}`);
      return bytes;
    },
    async fetchRow(id) {
      calls.push("fetch");
      return server.rows.get(id) ?? null;
    },
    async uploadFile(path, data) {
      calls.push(`upload ${path}`);
      server.files.set(path, data);
    },
    async insertRow(row) {
      calls.push("insert");
      if (server.rows.has(row.id)) return { conflict: true };
      server.rows.set(row.id, { createdBy: row.created_by, sha256: row.spectra_sha256 });
      inserted.push(row);
      return { conflict: false };
    },
    async markUploaded(id, sync) {
      calls.push("mark");
      marked.push({ id, sync });
    },
    server: SERVER,
  };
  return { deps, calls, marked, inserted, server };
}

describe("sendObservation", () => {
  it("uploads the file first, then the row, and marks it locally last", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const { deps, calls, marked, inserted, server } = fakes(bytes);

    expect(await sendObservation(deps, meta, USER, NOW)).toEqual({ ok: true, already: false });
    expect(calls).toEqual(["fetch", `read ${meta.id}`, `upload ${USER}/${meta.id}/spectra.f32le`, "insert", "mark"]);
    expect(inserted[0].created_by).toBe(USER);
    expect(inserted[0].spectra_bytes).toBe(48);
    expect(server.files.get(`${USER}/${meta.id}/spectra.f32le`)).toBe(bytes);
    expect(marked).toEqual([{ id: meta.id, sync: { uploadedAt: "2026-11-27T20:00:00.000Z", ownerId: USER, server: SERVER } }]);
  });

  it("counts as uploaded without uploading the file if the server has the same digest", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const server: Server = { rows: new Map([[meta.id, { createdBy: OTHER, sha256: meta.spectraSha256 }]]), files: new Map() };
    const { deps, calls, marked } = fakes(bytes, server);

    // Observation already uploaded by another member from the same computer: no file is written to this member's folder.
    expect(await sendObservation(deps, meta, USER, NOW)).toEqual({ ok: true, already: true });
    expect(calls).toEqual(["fetch", "mark"]);
    expect(server.files.size).toBe(0);
    expect(marked[0].sync.ownerId).toBe(OTHER);
    expect(marked[0].sync.server).toBe(SERVER);
  });

  it("fails and changes nothing if the same id has a different digest", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const server: Server = { rows: new Map([[meta.id, { createdBy: USER, sha256: "b".repeat(64) }]]), files: new Map() };
    const { deps, calls } = fakes(bytes, server);

    const result = await sendObservation(deps, meta, USER, NOW);
    expect(result).toEqual({ ok: false, message: "The server has a different observation with the same id. This observation was not uploaded." });
    expect(calls).toEqual(["fetch"]);
  });

  it("counts as uploaded if the insert conflicts and the row is the user's own", async () => {
    // Row inserted by an earlier attempt whose response was lost.
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const { deps, calls, marked, server } = fakes(bytes);
    const original = deps.insertRow;
    deps.insertRow = async (row) => {
      server.rows.set(row.id, { createdBy: USER, sha256: row.spectra_sha256 });
      return original(row);
    };

    expect(await sendObservation(deps, meta, USER, NOW)).toEqual({ ok: true, already: true });
    expect(calls).toEqual(["fetch", `read ${meta.id}`, `upload ${USER}/${meta.id}/spectra.f32le`, "insert", "fetch", "mark"]);
    expect(server.files.size).toBe(1);
    expect(marked[0].sync.ownerId).toBe(USER);
  });

  it("fails if the insert conflicts and the row belongs to someone else; keeps the file, writes no marker", async () => {
    // Insert conflict with a row owned by another member after this member uploaded the file
    // (inconsistent state). The file is left in place and no upload mark is written.
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const { deps, calls, marked, server } = fakes(bytes);
    const original = deps.insertRow;
    deps.insertRow = async (row) => {
      server.rows.set(row.id, { createdBy: OTHER, sha256: row.spectra_sha256 });
      return original(row);
    };

    expect(await sendObservation(deps, meta, USER, NOW)).toEqual({
      ok: false,
      message: "The server has another member's record with this id. This observation was not uploaded; tell the team admin.",
    });
    expect(calls).toEqual(["fetch", `read ${meta.id}`, `upload ${USER}/${meta.id}/spectra.f32le`, "insert", "fetch"]);
    expect(server.files.size).toBe(1);
    expect(marked).toEqual([]);
  });

  it("lists the possible reasons if the server rejects the file", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const { deps, marked } = fakes(bytes);
    deps.uploadFile = () => Promise.reject({ statusCode: "403", message: "new row violates row-level security policy" });

    const result = await sendObservation(deps, meta, USER, NOW);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toMatch(/The server did not accept the file/);
    expect(result.ok === false && result.message).toMatch(/quota/);
    expect(marked).toEqual([]);
  });

  it("does not change local state on a network error", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const offline = () => Promise.reject(new TypeError("Failed to fetch"));

    for (const failing of ["fetchRow", "uploadFile", "insertRow"] as const) {
      const { deps, calls, marked } = fakes(bytes);
      deps[failing] = offline;
      const result = await sendObservation(deps, meta, USER, NOW);
      expect(result).toEqual({ ok: false, message: "Could not reach the server. Check your internet connection." });
      expect(marked).toEqual([]);
      expect(calls).not.toContain("mark");
    }
  });

  it("retrying an interrupted upload leaves one row and one file", async () => {
    const bytes = fileBytes();
    const meta = await metaFor(bytes);
    const first = fakes(bytes);
    const working = first.deps.insertRow;
    first.deps.insertRow = () => Promise.reject(new TypeError("Failed to fetch"));
    expect((await sendObservation(first.deps, meta, USER, NOW)).ok).toBe(false);
    expect(first.server.files.size).toBe(1);
    expect(first.server.rows.size).toBe(0);

    first.deps.insertRow = working;
    expect(await sendObservation(first.deps, meta, USER, NOW)).toEqual({ ok: true, already: false });
    expect(first.server.files.size).toBe(1);
    expect(first.server.rows.size).toBe(1);

    expect(await sendObservation(first.deps, meta, USER, NOW)).toEqual({ ok: true, already: true });
    expect(first.server.rows.size).toBe(1);
  });

  it("rejects a file over the limit without any request", async () => {
    const meta = sampleMeta({
      spectrumCount: 6401,
      format: { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2048, integrationS: 1, unit: "raw" },
    });
    expect(6401 * 2048 * 4).toBeGreaterThan(MAX_UPLOAD_BYTES);
    const { deps, calls } = fakes(fileBytes());

    const result = await sendObservation(deps, meta, USER, NOW);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toMatch(/50 MB/);
    expect(calls).toEqual([]);
  });

  it("does not upload a local file that does not match its metadata", async () => {
    const meta = await metaFor(fileBytes(1));
    const { deps, calls } = fakes(fileBytes(2));
    const result = await sendObservation(deps, meta, USER, NOW);
    expect(result).toEqual({ ok: false, message: "The local file does not match its metadata; the observation was not uploaded." });
    expect(calls).toEqual(["fetch", `read ${meta.id}`]);

    const short = fakes(new ArrayBuffer(8));
    expect((await sendObservation(short.deps, meta, USER, NOW)).ok).toBe(false);
    expect(short.calls).toEqual(["fetch", `read ${meta.id}`]);
  });

  it("shows the Rust message if the local file cannot be read", async () => {
    const meta = await metaFor(fileBytes());
    const { deps, calls } = fakes(fileBytes());
    deps.readSpectra = () => Promise.reject("Observation file is corrupt: the file digest does not match the digest in the metadata");
    const result = await sendObservation(deps, meta, USER, NOW);
    expect(result).toEqual({ ok: false, message: "Observation file is corrupt: the file digest does not match the digest in the metadata" });
    expect(calls).toEqual(["fetch"]);
  });
});
