// Integration test of observation upload and the team's observations against a real Supabase instance.
// Observations are produced by the Rust crate rt-observe and uploaded with the front-end modules;
// the only departure from the app is that spectrum files are read from disk rather than through a
// Tauri command.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { credentialsFor } from "../../shared/access-code.mjs";
import { describeError } from "../../src/auth/messages";
import { SPECTRA_BUCKET, spectraPath, type ObservationMeta, type SyncState } from "../../src/lib/observation";
import { decodeSpectra, meanSpectrum } from "../../src/lib/spectra";
import { sendObservation, uploadDeps } from "../../src/observe/upload";
import {
  cursorOf,
  downloadSpectra,
  listObservations,
  updateText,
  type RemoteObservation,
} from "../../src/records/api";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

/** Members cannot delete; test data is removed with the service_role key, which the env files supply. */
const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function purge(ownerId: string, id: string): Promise<void> {
  await service.storage.from(SPECTRA_BUCKET).remove([spectraPath(ownerId, id)]);
  await service.from("observations").delete().eq("id", id);
}

function newClient(url = env("SUPABASE_URL")): SupabaseClient {
  return createClient(url, env("SUPABASE_ANON_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
}

async function signIn(prefix: "A" | "B") {
  const client = newClient();
  // Access code alone, as in the app.
  const { data, error } = await client.auth.signInWithPassword(await credentialsFor(env(`RT_TEST_${prefix}_CODE`)));
  if (error) throw error;
  return { client, id: data.user.id };
}

let dir: string;
let metas: ObservationMeta[];
let a: { client: SupabaseClient; id: string };
let b: { client: SupabaseClient; id: string };
/** Profile name of account A; project-dependent. */
let nameOfA: string;
const marks = new Map<string, SyncState>();

function readBytes(id: string): ArrayBuffer {
  const file = readFileSync(path.join(dir, id, "spectra.f32le"));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
}

/** Upload dependencies of the app, except that the spectrum file is read from disk and the upload mark is kept in memory. */
function deps(client: SupabaseClient) {
  return uploadDeps(
    client,
    {
      readSpectra: async (id) => readBytes(id),
      markUploaded: async (id, sync) => {
        marks.set(id, sync);
      },
    },
    new URL(env("SUPABASE_URL")).origin,
  );
}

/** Subset of the given ids visible to the client, in chunks of 100 ids per request. */
async function existingIds(client: SupabaseClient, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += 100) {
    const { data, error } = await client
      .from("observations")
      .select("id")
      .in("id", ids.slice(start, start + 100));
    if (error) throw error;
    for (const row of data) found.add(row.id as string);
  }
  return found;
}

async function find(client: SupabaseClient, id: string): Promise<RemoteObservation | undefined> {
  // The table may hold other records; searched page by page, at most 20 pages of 50.
  let page = await listObservations(client, { limit: 50 });
  for (let guard = 0; guard < 20 && page.length > 0; guard += 1) {
    const hit = page.find((item) => item.summary.id === id);
    if (hit) return hit;
    page = await listObservations(client, { before: cursorOf(page[page.length - 1]), limit: 50 });
  }
  return undefined;
}

async function filesIn(client: SupabaseClient, folder: string): Promise<string[]> {
  const { data, error } = await client.storage.from(SPECTRA_BUCKET).list(folder);
  if (error) throw error;
  return data.map((entry) => entry.name);
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "rt-flow-"));
  const output = execFileSync("cargo", ["run", "-q", "-p", "rt-observe", "--example", "sample_observation", "--", dir, "3", "6"], {
    encoding: "utf8",
  });
  metas = output
    .trim()
    .split("\n")
    .map((id) => JSON.parse(readFileSync(path.join(dir, id, "meta.json"), "utf8")) as ObservationMeta);
  expect(metas).toHaveLength(3);
  a = await signIn("A");
  b = await signIn("B");
  const { data: profile, error } = await a.client.from("profiles").select("full_name").eq("id", a.id).single();
  if (error) throw error;
  nameOfA = profile.full_name as string;
});

afterAll(async () => {
  // Removes what failed tests left behind.
  for (const meta of metas ?? []) {
    await purge(a.id, meta.id);
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("upload and team observations flow", () => {
  it("B sees the observation A sent in the list, opens it and cannot change or delete it", async () => {
    const meta = metas[0];
    expect(await sendObservation(deps(a.client), meta, a.id, new Date())).toEqual({ ok: true, already: false });
    expect(marks.get(meta.id)?.ownerId).toBe(a.id);
    expect(marks.get(meta.id)?.server).toBe(new URL(env("SUPABASE_URL")).origin);

    const seen = await find(b.client, meta.id);
    expect(seen).toBeDefined();
    expect(seen!.createdBy).toBe(a.id);
    expect(seen!.ownerName).toBe(nameOfA);
    expect(seen!.summary.targetName).toBe(meta.targetName);
    expect(seen!.summary.spectrumCount).toBe(6);
    expect(seen!.summary.format.channels).toBe(2048);
    expect(seen!.summary.source).toBe("synthetic");
    expect(seen!.summary.sha256).toBe(meta.spectraSha256);
    expect(seen!.summary.preview).toHaveLength(256);
    expect(new Date(seen!.summary.startedAt).getTime()).toBe(new Date(meta.startedAt).getTime());
    expect(new Date(seen!.summary.endedAt).getTime() - new Date(seen!.summary.startedAt).getTime()).toBe(6000);

    const downloaded = meanSpectrum(await downloadSpectra(b.client, seen!));
    const local = meanSpectrum(decodeSpectra(readBytes(meta.id), meta.format.channels));
    expect(Array.from(downloaded)).toEqual(Array.from(local));

    const deleted = await b.client.from("observations").delete().eq("id", meta.id).select("id");
    expect(deleted.data ?? []).toEqual([]);
    await expect(updateText(b.client, meta.id, { targetName: "written by B", notes: "" })).rejects.toThrow();
    const still = await find(a.client, meta.id);
    expect(still?.summary.targetName).toBe(meta.targetName);
    expect(await filesIn(a.client, `${a.id}/${meta.id}`)).toEqual(["spectra.f32le"]);
  });

  it("sending the same observation twice leaves one record and one file on the server", async () => {
    const meta = metas[0];
    expect(await sendObservation(deps(a.client), meta, a.id, new Date())).toEqual({ ok: true, already: true });
    const { data } = await a.client.from("observations").select("id").eq("id", meta.id);
    expect(data).toHaveLength(1);
    expect(await filesIn(a.client, `${a.id}/${meta.id}`)).toEqual(["spectra.f32le"]);
  });

  it("another user sending from the same device creates no new row or file", async () => {
    const meta = metas[0];
    marks.delete(meta.id);
    expect(await sendObservation(deps(b.client), meta, b.id, new Date())).toEqual({ ok: true, already: true });
    expect(marks.get(meta.id)?.ownerId).toBe(a.id);
    expect(await filesIn(b.client, `${b.id}/${meta.id}`)).toEqual([]);
    const { data } = await b.client.from("observations").select("created_by").eq("id", meta.id);
    expect(data).toEqual([{ created_by: a.id }]);
  });

  it("if the server is unreachable the upload fails and no local mark is written", async () => {
    const meta = metas[1];
    const unreachable = newClient("http://127.0.0.1:9");
    const result = await sendObservation(deps(unreachable), meta, a.id, new Date());
    // Compared with the app's own network-error message, independent of its wording.
    expect(result).toEqual({ ok: false, message: describeError(new TypeError("Failed to fetch")) });
    expect(marks.has(meta.id)).toBe(false);

    // With the connection restored, the same observation uploads.
    expect(await sendObservation(deps(a.client), meta, a.id, new Date())).toEqual({ ok: true, already: false });
    expect(marks.get(meta.id)?.ownerId).toBe(a.id);
  });

  it("another member cannot claim an observation whose file is uploaded but whose row is not inserted", async () => {
    // A's upload interrupted after the file, before the row.
    const meta = metas[2];
    await deps(a.client).uploadFile(spectraPath(a.id, meta.id), readBytes(meta.id));
    marks.delete(meta.id);

    const attempt = await sendObservation(deps(b.client), meta, b.id, new Date());
    expect(attempt.ok).toBe(false);
    expect(marks.has(meta.id)).toBe(false);
    expect(await filesIn(b.client, `${b.id}/${meta.id}`)).toEqual([]);
    expect(await existingIds(b.client, [meta.id])).toEqual(new Set());

    // A completes the upload and owns the record.
    expect(await sendObservation(deps(a.client), meta, a.id, new Date())).toEqual({ ok: true, already: false });
    const { data } = await b.client.from("observations").select("created_by").eq("id", meta.id);
    expect(data).toEqual([{ created_by: a.id }]);
  });

  it("a signed-out request cannot read observations", async () => {
    await expect(listObservations(newClient(), { limit: 5 })).rejects.toMatchObject({ code: "42501" });
    const { data, error } = await newClient().storage.from(SPECTRA_BUCKET).download(spectraPath(a.id, metas[0].id));
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("the list is paged from newest to oldest without skipping or repeating rows", async () => {
    expect(await sendObservation(deps(a.client), metas[2], a.id, new Date())).toEqual({ ok: true, already: true });
    const ours = new Set(metas.map((meta) => meta.id));
    const seen: string[] = [];
    let page = await listObservations(b.client, { limit: 2 });
    for (let guard = 0; guard < 200 && page.length > 0; guard += 1) {
      seen.push(...page.map((item) => item.summary.id));
      page = await listObservations(b.client, { before: cursorOf(page[page.length - 1]), limit: 2 });
    }
    expect(new Set(seen).size).toBe(seen.length);
    // All three observations appear, in descending order of start time.
    expect(seen.filter((id) => ours.has(id))).toEqual([metas[2].id, metas[1].id, metas[0].id]);
    expect(await existingIds(b.client, [...ours, "00000000-0000-4000-8000-000000000000"])).toEqual(ours);
  });

  it("the owner edits the target name and the notes, then invalidates the observation with a reason; the row and file stay", async () => {
    const meta = metas[0];
    await updateText(a.client, meta.id, { targetName: "Cygnus, l = 80°", notes: "corrected" });
    const edited = await find(b.client, meta.id);
    expect(edited?.summary.targetName).toBe("Cygnus, l = 80°");
    expect(edited?.summary.notes).toBe("corrected");
    expect(edited?.summary.sha256).toBe(meta.spectraSha256);

    const { error } = await a.client.rpc("invalidate_observation", { observation_id: meta.id, reason: "calibration error" });
    expect(error).toBeNull();
    const { data } = await b.client.from("observations").select("invalid_reason, invalidated_by").eq("id", meta.id).single();
    expect(data).toEqual({ invalid_reason: "calibration error", invalidated_by: a.id });
    expect(await existingIds(b.client, [meta.id])).toEqual(new Set([meta.id]));
    expect(await filesIn(b.client, `${a.id}/${meta.id}`)).toEqual(["spectra.f32le"]);

    const again = await a.client.rpc("invalidate_observation", { observation_id: meta.id, reason: "twice" });
    expect(again.error).not.toBeNull();
  });
});
