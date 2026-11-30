// Tests of the row-level security and storage policies. The requests under test are made as two
// regular accounts; the service_role key only checks stored rows and removes test data.
//
//   node --env-file=<URL and keys> --env-file=<test accounts> --test supabase/tests/rls.mjs
//
// Requires SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and the access codes of two
// test accounts (RT_TEST_A_CODE, RT_TEST_B_CODE); the admin tests run only if RT_TEST_ADMIN_CODE is
// set. The service_role key is required because members cannot delete anything, so rows and files
// created by the tests are removed with it afterwards.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import process from "node:process";
import test, { after, before } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { credentialsFor, normalizeCode } from "../../shared/access-code.mjs";

function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

const URL = env("SUPABASE_URL");
const ANON_KEY = env("SUPABASE_ANON_KEY");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const HAS_ADMIN = Boolean(process.env.RT_TEST_ADMIN_CODE);
const BUCKET = "spectra";
const CHANNELS = 16;
const SPECTRA = 3;

function newClient() {
  return createClient(URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Sign-in with the access code alone, as in the app. */
async function signInWithCode(code) {
  const client = newClient();
  const { data, error } = await client.auth.signInWithPassword(await credentialsFor(code));
  return { client, id: data.user?.id ?? null, error };
}

async function signIn(prefix) {
  const { client, id, error } = await signInWithCode(env(`RT_TEST_${prefix}_CODE`));
  assert.equal(error, null, `${prefix} could not sign in: ${error?.message}`);
  return { client, id };
}

/** Synthetic spectrum file, little-endian float32, SPECTRA × CHANNELS values. */
function spectraBytes(seed) {
  const values = new Float32Array(SPECTRA * CHANNELS);
  for (let i = 0; i < values.length; i += 1) values[i] = 150 + ((i * 7 + seed) % 13);
  return Buffer.from(values.buffer);
}

function pathOf(ownerId, observationId) {
  return `${ownerId}/${observationId}/spectra.f32le`;
}

function rowFor(ownerId, observationId, bytes, overrides = {}) {
  return {
    id: observationId,
    created_by: ownerId,
    started_at: "2026-11-27T19:00:00.000Z",
    ended_at: "2026-11-27T19:00:03.000Z",
    target_name: "RLS test",
    notes: "",
    site_latitude_deg: 37.78,
    site_longitude_deg: 29.09,
    site_height_m: 350,
    mount_mode: "fixed",
    azimuth_deg: 180,
    elevation_deg: 45,
    target_frame: null,
    target_lon_deg: null,
    target_lat_deg: null,
    center_frequency_hz: 1420405000,
    sample_rate_hz: 2400000,
    channel_count: CHANNELS,
    spectrum_count: SPECTRA,
    integration_s: 1,
    unit: "raw",
    source: "synthetic",
    source_params: { seed: 1 },
    hardware: {},
    device_name: "rls-test",
    app_version: "0.1.0",
    interrupted: false,
    spectra_path: pathOf(ownerId, observationId),
    spectra_sha256: createHash("sha256").update(bytes).digest("hex"),
    spectra_bytes: bytes.length,
    preview: Array.from({ length: CHANNELS }, (_, i) => 150 + i),
    ...overrides,
  };
}

function upload(client, path, bytes) {
  return client.storage.from(BUCKET).upload(path, bytes, { contentType: "application/octet-stream", upsert: true });
}

const service = createClient(URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

/** Removes a test observation and its file; only service_role may delete. */
async function purge(ownerId, id) {
  await service.storage.from(BUCKET).remove([pathOf(ownerId, id)]);
  await service.from("observations").delete().eq("id", id);
}

let a;
let b;
const observationId = randomUUID();
const bytes = spectraBytes(1);
const created = new Set();

before(async () => {
  a = await signIn("A");
  b = await signIn("B");
  assert.notEqual(a.id, b.id);
});

after(async () => {
  // Removes what failed tests left behind; everything in `created` belongs to A.
  for (const id of created) await purge(a.id, id);
});

test("1. a signed-out request cannot read anything", async () => {
  const anon = newClient();
  for (const table of ["observations", "profiles"]) {
    const { data, error } = await anon.from(table).select("*").limit(1);
    assert.equal(data, null, `${table} was readable`);
    assert.equal(error?.code, "42501", `${table}: ${JSON.stringify(error)}`);
  }
  const listed = await anon.storage.from(BUCKET).list("");
  assert.deepEqual(listed.data ?? [], []);
});

test("2. a sign-up request is refused", async () => {
  const { data, error } = await newClient().auth.signUp({
    email: `rt-nobody-${randomUUID()}@example.com`,
    password: randomUUID(),
  });
  assert.equal(data.user, null);
  assert.equal(error?.code, "signup_disabled", JSON.stringify(error));
});

test("3. A adds an observation in their own name and uploads its file", async () => {
  const uploaded = await upload(a.client, pathOf(a.id, observationId), bytes);
  assert.equal(uploaded.error, null, uploaded.error?.message);

  created.add(observationId);
  const { data, error } = await a.client.from("observations").insert(rowFor(a.id, observationId, bytes)).select("id, created_by, created_at");
  assert.equal(error, null, error?.message);
  assert.equal(data[0].created_by, a.id);
  assert.ok(Math.abs(Date.now() - Date.parse(data[0].created_at)) < 60_000, "created_at must be the server time");
});

test("4. B sees the observation and downloads the file", async () => {
  const { data, error } = await b.client
    .from("observations")
    .select("id, target_name, spectra_path, spectra_sha256, preview, owner:profiles!observations_created_by_fkey(full_name)")
    .eq("id", observationId);
  assert.equal(error, null, error?.message);
  assert.equal(data.length, 1);
  assert.equal(data[0].target_name, "RLS test");
  assert.equal(data[0].preview.length, CHANNELS);
  assert.equal(typeof data[0].owner.full_name, "string");

  const downloaded = await b.client.storage.from(BUCKET).download(data[0].spectra_path);
  assert.equal(downloaded.error, null, downloaded.error?.message);
  const received = Buffer.from(await downloaded.data.arrayBuffer());
  assert.equal(createHash("sha256").update(received).digest("hex"), data[0].spectra_sha256);
});

test("5. B cannot change, invalidate or delete A's observation or file", async () => {
  const updated = await b.client.from("observations").update({ notes: "written by B" }).eq("id", observationId).select("id");
  assert.equal(updated.error, null);
  assert.deepEqual(updated.data, [], "B was able to update");

  const deleted = await b.client.from("observations").delete().eq("id", observationId).select("id");
  // The delete privilege is revoked, so the request is refused outright.
  assert.equal(deleted.error?.code, "42501", JSON.stringify(deleted.error));
  assert.deepEqual(deleted.data ?? [], [], "B was able to delete");

  const invalidated = await b.client.rpc("invalidate_observation", { observation_id: observationId, reason: "x" });
  assert.notEqual(invalidated.error, null, "B was able to invalidate");

  const removed = await b.client.storage.from(BUCKET).remove([pathOf(a.id, observationId)]);
  assert.deepEqual(removed.data ?? [], [], "B was able to delete the file");

  const overwritten = await upload(b.client, pathOf(a.id, observationId), spectraBytes(2));
  assert.notEqual(overwritten.error, null, "B was able to overwrite A's file");

  const planted = await upload(b.client, pathOf(a.id, randomUUID()), spectraBytes(2));
  assert.notEqual(planted.error, null, "B was able to put a file in A's folder");

  const { data } = await a.client.from("observations").select("notes, invalidated_at").eq("id", observationId).single();
  assert.equal(data.notes, "");
  assert.equal(data.invalidated_at, null);
  const stillThere = await a.client.storage.from(BUCKET).download(pathOf(a.id, observationId));
  assert.equal(Buffer.from(await stillThere.data.arrayBuffer()).equals(bytes), true);
});

test("6. B cannot add an observation in A's name", async () => {
  const id = randomUUID();
  const { error } = await b.client.from("observations").insert(rowFor(a.id, id, bytes));
  assert.equal(error?.code, "42501", JSON.stringify(error));
  const { data } = await a.client.from("observations").select("id").eq("id", id);
  assert.deepEqual(data, []);
});

test("7. a second insert with the same id conflicts and one row remains", async () => {
  const { error } = await a.client.from("observations").insert(rowFor(a.id, observationId, bytes));
  assert.equal(error?.code, "23505", JSON.stringify(error));
  const { data } = await a.client.from("observations").select("id").eq("id", observationId);
  assert.equal(data.length, 1);
});

test("8. the owner changes only the target name and the notes", async () => {
  const text = await a.client
    .from("observations")
    .update({ target_name: "Cygnus", notes: "corrected" })
    .eq("id", observationId)
    .select("target_name, notes");
  assert.equal(text.error, null, text.error?.message);
  assert.deepEqual(text.data, [{ target_name: "Cygnus", notes: "corrected" }]);

  for (const change of [{ spectrum_count: 99 }, { created_by: b.id }, { started_at: "2020-01-01T00:00:00Z" }, { spectra_sha256: "0".repeat(64) }]) {
    const { error } = await a.client.from("observations").update(change).eq("id", observationId);
    assert.equal(error?.code, "42501", `${Object.keys(change)[0]}: ${JSON.stringify(error)}`);
  }
});

test("9. an inconsistent row is refused", async () => {
  const id = randomUUID();
  // The file is uploaded first; without it the insert policy would reject every row before the
  // check constraints are evaluated.
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), bytes)).error, null);
  const bad = [
    ["wrong file size", { spectra_bytes: bytes.length + 4 }, "23514"],
    // No file exists at that path, so the insert policy rejects the row (42501, not 23514).
    ["path pointing to someone else's folder", { spectra_path: pathOf(b.id, id) }, "42501"],
    ["invalid azimuth", { azimuth_deg: 360 }, "23514"],
    ["target coordinate in fixed mode", { target_frame: "galactic", target_lon_deg: 80, target_lat_deg: 0 }, "23514"],
    ["missing target in tracking mode", { mount_mode: "tracking" }, "23514"],
    ["malformed hash", { spectra_sha256: "xyz" }, "23514"],
    ["empty preview", { preview: [] }, "23514"],
    ["null in preview", { preview: [150, null, 151] }, "23514"],
    ["NaN in preview", { preview: [150, "NaN", 151] }, "23514"],
    ["infinity in preview", { preview: [150, "Infinity"] }, "23514"],
    ["two-dimensional preview", { preview: [[150, 151], [152, 153]] }, "23514"],
    ["infinite start time", { started_at: "infinity", ended_at: "infinity" }, "23514"],
    ["file size over the limit", { channel_count: 65536, spectrum_count: 201, spectra_bytes: 201 * 65536 * 4 }, "23514"],
    ["upload time written by the client", { created_at: "2020-01-01T00:00:00Z" }, "42501"],
  ];
  for (const [label, overrides, code] of bad) {
    const { error } = await a.client.from("observations").insert(rowFor(a.id, id, bytes, overrides));
    assert.equal(error?.code, code, `${label}: ${JSON.stringify(error)}`);
  }
  const { data } = await a.client.from("observations").select("id").eq("id", id);
  assert.deepEqual(data, []);
  await purge(a.id, id);
  created.delete(id);
});

test("10. nobody can change their own role or profile", async () => {
  const { data: profiles, error } = await a.client.from("profiles").select("id, full_name, role").in("id", [a.id, b.id]);
  assert.equal(error, null, error?.message);
  assert.equal(profiles.length, 2);
  assert.equal(profiles.find((profile) => profile.id === a.id).role, "member");

  const promoted = await a.client.from("profiles").update({ role: "admin" }).eq("id", a.id);
  assert.equal(promoted.error?.code, "42501", JSON.stringify(promoted.error));
});

test("11. an admin edits someone else's observation and cannot delete it", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const id = randomUUID();
  const fileBytes = spectraBytes(3);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), fileBytes)).error, null);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, fileBytes))).error, null);

  const edited = await admin.client.from("observations").update({ notes: "admin note" }).eq("id", id).select("notes");
  assert.deepEqual(edited.data, [{ notes: "admin note" }]);

  const removed = await admin.client.storage.from(BUCKET).remove([pathOf(a.id, id)]);
  assert.deepEqual(removed.data ?? [], [], "the admin was able to delete the file");
  const deleted = await admin.client.from("observations").delete().eq("id", id).select("id");
  assert.deepEqual(deleted.data ?? [], [], "the admin was able to delete the row");
});

test("13. an observation row cannot be inserted before its file is uploaded", async () => {
  const { error } = await a.client.from("observations").insert(rowFor(a.id, randomUUID(), bytes));
  assert.equal(error?.code, "42501", JSON.stringify(error));
});

test("14. another member cannot claim the id of an observation whose file is uploaded", async () => {
  // File uploaded by A, row not yet inserted (e.g. interrupted connection); the id belongs to A.
  const id = randomUUID();
  const file = spectraBytes(5);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), file)).error, null);

  const planted = await upload(b.client, pathOf(b.id, id), file);
  assert.notEqual(planted.error, null, "B was able to put a file with the same id in their own folder");
  const claimed = await b.client.from("observations").insert(rowFor(b.id, id, file));
  assert.equal(claimed.error?.code, "42501", JSON.stringify(claimed.error));

  const own = await a.client.from("observations").insert(rowFor(a.id, id, file));
  assert.equal(own.error, null, own.error?.message);
  const { data } = await b.client.from("observations").select("created_by").eq("id", id);
  assert.deepEqual(data, [{ created_by: a.id }]);

  await purge(a.id, id);
  created.delete(id);
});

test("15. a file linked to a record cannot be overwritten; before the record exists it can be uploaded again", async () => {
  const id = randomUUID();
  const file = spectraBytes(6);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), file)).error, null);
  // Retry of an interrupted upload, permitted while no row exists.
  const again = await upload(a.client, pathOf(a.id, id), file);
  assert.equal(again.error, null, again.error?.message);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, file))).error, null);

  const overwritten = await upload(a.client, pathOf(a.id, id), spectraBytes(7));
  assert.notEqual(overwritten.error, null, "a file linked to a record was overwritten");
  const still = await a.client.storage.from(BUCKET).download(pathOf(a.id, id));
  assert.equal(Buffer.from(await still.data.arrayBuffer()).equals(file), true);

  await purge(a.id, id);
  created.delete(id);
});

test("16. anonymous sign-in is disabled", async () => {
  const { data, error } = await newClient().auth.signInAnonymously();
  assert.equal(data.session, null);
  assert.notEqual(error, null);
});

test("17. sign-in uses the code alone: a different spelling opens the same account, a wrong code is not recognised", async () => {
  const code = env("RT_TEST_A_CODE");
  // Lower case, spaces in place of hyphens; normalizes to the same code.
  const respelled = ` ${normalizeCode(code).toLowerCase().replace(/(.{3})/g, "$1 ")} `;
  const same = await signInWithCode(respelled);
  assert.equal(same.error, null, same.error?.message);
  assert.equal(same.id, a.id);

  const wrong = await signInWithCode(`${normalizeCode(code).slice(0, -1)}${normalizeCode(code).endsWith("A") ? "B" : "A"}`);
  assert.equal(wrong.id, null);
  assert.equal(wrong.error?.code, "invalid_credentials", JSON.stringify(wrong.error));
});

test("12. the owner invalidates their own observation; the row and file stay and cannot be deleted", async () => {
  const invalidated = await a.client.rpc("invalidate_observation", { observation_id: observationId, reason: "  calibration error " });
  assert.equal(invalidated.error, null, invalidated.error?.message);

  const { data, error } = await b.client
    .from("observations")
    .select("invalid_reason, invalidated_by, invalidated_at")
    .eq("id", observationId)
    .single();
  assert.equal(error, null, error?.message);
  assert.equal(data.invalid_reason, "calibration error");
  assert.equal(data.invalidated_by, a.id);
  assert.ok(Math.abs(Date.now() - Date.parse(data.invalidated_at)) < 60_000, "invalidated_at must be the server time");

  const deleted = await a.client.from("observations").delete().eq("id", observationId).select("id");
  assert.deepEqual(deleted.data ?? [], [], "the owner was able to delete the row");
  const removed = await a.client.storage.from(BUCKET).remove([pathOf(a.id, observationId)]);
  assert.deepEqual(removed.data ?? [], [], "the owner was able to delete the file");
  const still = await b.client.storage.from(BUCKET).download(pathOf(a.id, observationId));
  assert.equal(still.error, null, still.error?.message);

  const again = await a.client.rpc("invalidate_observation", { observation_id: observationId, reason: "twice" });
  assert.notEqual(again.error, null, "an invalid observation was invalidated again");
});

test("18. an empty or over-long reason is refused", async () => {
  const id = randomUUID();
  const file = spectraBytes(8);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), file)).error, null);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, file))).error, null);

  for (const reason of ["  ", "", "\n\t ", "\f\v\r\n", "x".repeat(501)]) {
    const { error } = await a.client.rpc("invalidate_observation", { observation_id: id, reason });
    assert.notEqual(error, null, `reason ${JSON.stringify(reason.slice(0, 8))} of ${reason.length} characters was accepted`);
  }
  const { data } = await a.client.from("observations").select("invalidated_at").eq("id", id).single();
  assert.equal(data.invalidated_at, null);

  const longest = await a.client.rpc("invalidate_observation", { observation_id: id, reason: "x".repeat(500) });
  assert.equal(longest.error, null, longest.error?.message);
});

test("19. only an admin restores an invalid observation", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const refused = await a.client.rpc("restore_observation", { observation_id: observationId });
  assert.notEqual(refused.error, null, "the owner was able to restore");
  const before = await a.client.from("observations").select("invalid_reason").eq("id", observationId).single();
  assert.equal(before.data.invalid_reason, "calibration error");

  const restored = await admin.client.rpc("restore_observation", { observation_id: observationId });
  assert.equal(restored.error, null, restored.error?.message);
  const { data } = await a.client
    .from("observations")
    .select("invalidated_at, invalidated_by, invalid_reason")
    .eq("id", observationId)
    .single();
  assert.deepEqual(data, { invalidated_at: null, invalidated_by: null, invalid_reason: null });
});

test("20. the id of an invalid observation cannot be inserted again", async () => {
  const id = randomUUID();
  const file = spectraBytes(9);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), file)).error, null);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, file))).error, null);
  assert.equal((await a.client.rpc("invalidate_observation", { observation_id: id, reason: "bad" })).error, null);

  const { error } = await a.client.from("observations").insert(rowFor(a.id, id, file));
  assert.equal(error?.code, "23505", JSON.stringify(error));
});

/** A's own observation with an uploaded file. */
async function ownObservation(seed) {
  const id = randomUUID();
  const file = spectraBytes(seed);
  created.add(id);
  assert.equal((await upload(a.client, pathOf(a.id, id), file)).error, null);
  return { id, file };
}

test("21. the owner cannot clear an invalidation with a plain update", async () => {
  const { id, file } = await ownObservation(10);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, file))).error, null);
  assert.equal((await a.client.rpc("invalidate_observation", { observation_id: id, reason: "bad" })).error, null);

  const cleared = await a.client
    .from("observations")
    .update({ invalidated_at: null, invalidated_by: null, invalid_reason: null })
    .eq("id", id)
    .select("id");
  assert.ok(cleared.error?.code === "42501" || (cleared.error === null && cleared.data.length === 0), JSON.stringify(cleared));

  const { data, error } = await service.from("observations").select("invalidated_at, invalid_reason").eq("id", id).single();
  assert.equal(error, null, error?.message);
  assert.notEqual(data.invalidated_at, null, "the invalidation was cleared");
  assert.equal(data.invalid_reason, "bad");
});

test("22. a member cannot insert an observation that is already invalidated", async () => {
  const { id, file } = await ownObservation(11);
  const preset = { invalidated_at: new Date().toISOString(), invalidated_by: a.id, invalid_reason: "preset" };
  const { error } = await a.client.from("observations").insert(rowFor(a.id, id, file, preset));
  assert.notEqual(error, null, "a row with a preset invalidation was inserted");

  const { data } = await service.from("observations").select("id").eq("id", id);
  assert.deepEqual(data, []);
});

test("23. the reason is trimmed of whitespace other than spaces, and letters are kept", async () => {
  const { id, file } = await ownObservation(12);
  assert.equal((await a.client.from("observations").insert(rowFor(a.id, id, file))).error, null);
  const { error } = await a.client.rpc("invalidate_observation", { observation_id: id, reason: "\n\tvery noisy v\r\n\f\v " });
  assert.equal(error, null, error?.message);

  const { data } = await service.from("observations").select("invalid_reason").eq("id", id).single();
  assert.equal(data.invalid_reason, "very noisy v");
});
