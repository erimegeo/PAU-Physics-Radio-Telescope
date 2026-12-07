// Tests of the data-packs bucket, the public.data_packs table and public.activate_data_pack. The
// requests under test are made as an ordinary account and, if given, an admin; the service_role
// key only removes test data afterwards.
//
//   node --env-file=<URL and keys> --env-file=<test accounts> --test supabase/tests/data-packs.mjs
//
// Requires the same variables as supabase/tests/rls.mjs.

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import process from "node:process";
import test, { after, before } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { credentialsFor } from "../../shared/access-code.mjs";

function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

const URL = env("SUPABASE_URL");
const ANON_KEY = env("SUPABASE_ANON_KEY");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const HAS_ADMIN = Boolean(process.env.RT_TEST_ADMIN_CODE);
const BUCKET = "data-packs";
const NAME = `rls-test-${randomUUID().slice(0, 8)}`;

function newClient() {
  return createClient(URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function signIn(prefix) {
  const client = newClient();
  const { data, error } = await client.auth.signInWithPassword(await credentialsFor(env(`RT_TEST_${prefix}_CODE`)));
  assert.equal(error, null, `${prefix} could not sign in: ${error?.message}`);
  return { client, id: data.user.id };
}

const service = createClient(URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const paths = [];
let A;

function packRow(version, overrides = {}) {
  const path = `${NAME}/v${version}-test.rtpack`;
  paths.push(path);
  return {
    name: NAME, version, kind: "hi-cube", header: { name: NAME, version }, license: "CC BY 4.0",
    attribution: "Test", size_bytes: 8, sha256: randomBytes(32).toString("hex"), storage_path: path, ...overrides,
  };
}

before(async () => {
  A = await signIn("A");
});

after(async () => {
  await service.from("data_packs").delete().eq("name", NAME);
  if (paths.length) await service.storage.from(BUCKET).remove(paths);
});

test("1. a signed-out request reads no rows", async () => {
  const { data, error } = await newClient().from("data_packs").select("id");
  assert.ok(error || data.length === 0);
});

test("2. a member reads packs and files but cannot insert, update, delete, activate or upload", async () => {
  const row = packRow(1);
  const inserted = await service.from("data_packs").insert(row).select("id").single();
  assert.equal(inserted.error, null);
  const file = await service.storage.from(BUCKET).upload(row.storage_path, new Blob(["RTPACK1\n"]), { contentType: "application/octet-stream" });
  assert.equal(file.error, null);

  const seen = await A.client.from("data_packs").select("id").eq("name", NAME);
  assert.equal(seen.data.length, 1);
  const download = await A.client.storage.from(BUCKET).download(row.storage_path);
  assert.equal(download.error, null);

  assert.notEqual((await A.client.from("data_packs").insert(packRow(2))).error, null);
  const upd = await A.client.from("data_packs").update({ active: true }).eq("id", inserted.data.id).select("id");
  assert.equal(upd.data.length, 0);
  const del = await A.client.from("data_packs").delete().eq("id", inserted.data.id).select("id");
  assert.equal(del.data.length, 0);
  assert.notEqual((await A.client.rpc("activate_data_pack", { p_id: inserted.data.id })).error, null);
  const stillInactive = await service.from("data_packs").select("active").eq("id", inserted.data.id).single();
  assert.equal(stillInactive.data.active, false);

  const path = `${NAME}/member.rtpack`;
  paths.push(path);
  const up = await A.client.storage.from(BUCKET).upload(path, new Blob(["x"]), { contentType: "application/octet-stream" });
  assert.notEqual(up.error, null);
  const rm = await A.client.storage.from(BUCKET).remove([row.storage_path]);
  assert.equal(rm.data.length, 0);
});

test("3. the bucket accepts only octet-stream files", async () => {
  const path = `${NAME}/text.txt`;
  paths.push(path);
  const up = await service.storage.from(BUCKET).upload(path, new Blob(["x"], { type: "text/plain" }), { contentType: "text/plain" });
  assert.notEqual(up.error, null);
});

test("4. an admin inserts and activates; activating the second version deactivates the first", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const v1 = packRow(11);
  const v2 = packRow(12);
  const r1 = await admin.client.from("data_packs").insert(v1).select("id").single();
  const r2 = await admin.client.from("data_packs").insert(v2).select("id").single();
  assert.equal(r1.error, null);
  assert.equal(r2.error, null);
  const up = await admin.client.storage.from(BUCKET).upload(v1.storage_path, new Blob(["RTPACK1\n"]), { contentType: "application/octet-stream" });
  assert.equal(up.error, null);

  assert.equal((await admin.client.rpc("activate_data_pack", { p_id: r1.data.id })).error, null);
  assert.equal((await admin.client.rpc("activate_data_pack", { p_id: r2.data.id })).error, null);
  const state = await service.from("data_packs").select("version, active").eq("name", NAME).in("version", [11, 12]).order("version");
  assert.deepEqual(state.data, [{ version: 11, active: false }, { version: 12, active: true }]);
});

test("5. a direct update that would make two versions active is rejected", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const state = await service.from("data_packs").select("id, version, active").eq("name", NAME).in("version", [11, 12]);
  const inactive = state.data.find((p) => !p.active);
  assert.ok(inactive, "test 4 must have run");
  const upd = await admin.client.from("data_packs").update({ active: true }).eq("id", inactive.id);
  assert.notEqual(upd.error, null);
});

test("6. the service role can activate a pack (the upload script path)", async () => {
  const row = packRow(21);
  const inserted = await service.from("data_packs").insert(row).select("id").single();
  assert.equal(inserted.error, null);
  assert.equal((await service.rpc("activate_data_pack", { p_id: inserted.data.id })).error, null);
  const state = await service.from("data_packs").select("active").eq("id", inserted.data.id).single();
  assert.equal(state.data.active, true);
});
