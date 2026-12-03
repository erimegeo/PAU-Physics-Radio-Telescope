// Tests of the team-files bucket and the public.team_files table (paurt.com). The requests under
// test are made as two regular accounts and, if given, an admin; the service_role key only removes
// test data afterwards.
//
//   node --env-file=<URL and keys> --env-file=<test accounts> --test supabase/tests/team-files.mjs
//
// Requires the same variables as supabase/tests/rls.mjs.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
const BUCKET = "team-files";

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
const created = [];
let A;
let B;

function newPath(ownerId, name = "model.glb") {
  const path = `${ownerId}/${randomUUID()}/${name}`;
  created.push(path);
  return path;
}

async function upload(client, path, text = "glTF test") {
  return client.storage.from(BUCKET).upload(path, new Blob([text]), { contentType: "model/gltf-binary", upsert: false });
}

function row(ownerId, path, overrides = {}) {
  return { object_path: path, file_name: "Çanak modeli.glb", size_bytes: 9, content_type: "model/gltf-binary", uploaded_by: ownerId, ...overrides };
}

before(async () => {
  A = await signIn("A");
  B = await signIn("B");
});

after(async () => {
  if (created.length) {
    await service.from("team_files").delete().in("object_path", created);
    await service.storage.from(BUCKET).remove(created);
  }
});

test("1. a signed-out request reads neither rows nor files", async () => {
  const anon = newClient();
  const { data, error } = await anon.from("team_files").select("id");
  assert.ok(error || data.length === 0);
  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  const download = await anon.storage.from(BUCKET).download(path);
  assert.notEqual(download.error, null);
});

test("2. A uploads into their own folder and registers the file; B sees the row and downloads the file", async () => {
  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  const insert = await A.client.from("team_files").insert(row(A.id, path)).select("id, file_name").single();
  assert.equal(insert.error, null);
  assert.equal(insert.data.file_name, "Çanak modeli.glb");
  const seen = await B.client.from("team_files").select("object_path").eq("object_path", path);
  assert.equal(seen.data.length, 1);
  const download = await B.client.storage.from(BUCKET).download(path);
  assert.equal(download.error, null);
  assert.equal(await download.data.text(), "glTF test");
});

test("3. B cannot upload into A's folder, register A's file or delete it", async () => {
  const foreign = newPath(A.id);
  assert.notEqual((await upload(B.client, foreign)).error, null);

  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  const claim = await B.client.from("team_files").insert(row(B.id, path));
  assert.notEqual(claim.error, null);
  assert.equal((await A.client.from("team_files").insert(row(A.id, path))).error, null);

  await B.client.from("team_files").delete().eq("object_path", path);
  await B.client.storage.from(BUCKET).remove([path]);
  const still = await service.from("team_files").select("id").eq("object_path", path);
  assert.equal(still.data.length, 1);
  const file = await service.storage.from(BUCKET).download(path);
  assert.equal(file.error, null);
});

test("4. a row cannot be registered before its file is uploaded", async () => {
  const path = newPath(A.id);
  const insert = await A.client.from("team_files").insert(row(A.id, path));
  assert.notEqual(insert.error, null);
});

test("5. a path outside the <user>/<uuid>/<name> form is refused", async () => {
  const flat = `${A.id}/model.glb`;
  created.push(flat);
  assert.notEqual((await upload(A.client, flat)).error, null);
});

test("6. the uploader deletes their own row and file", async () => {
  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  assert.equal((await A.client.from("team_files").insert(row(A.id, path))).error, null);
  const del = await A.client.from("team_files").delete().eq("object_path", path).select("id");
  assert.equal(del.data.length, 1);
  const rm = await A.client.storage.from(BUCKET).remove([path]);
  assert.equal(rm.error, null);
  assert.equal(rm.data.length, 1);
});

test("7. an admin deletes another member's row and file", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  assert.equal((await A.client.from("team_files").insert(row(A.id, path))).error, null);
  const del = await admin.client.from("team_files").delete().eq("object_path", path).select("id");
  assert.equal(del.data.length, 1);
  const rm = await admin.client.storage.from(BUCKET).remove([path]);
  assert.equal(rm.data.length, 1);
});

test("8. only the description can be changed, and only by the uploader or an admin", async () => {
  const path = newPath(A.id);
  assert.equal((await upload(A.client, path)).error, null);
  assert.equal((await A.client.from("team_files").insert(row(A.id, path))).error, null);
  const own = await A.client.from("team_files").update({ description: "Çanak, 2 mm levha" }).eq("object_path", path).select("description");
  assert.equal(own.data[0].description, "Çanak, 2 mm levha");
  const rename = await A.client.from("team_files").update({ file_name: "x.glb" }).eq("object_path", path);
  assert.notEqual(rename.error, null);
  const other = await B.client.from("team_files").update({ description: "B" }).eq("object_path", path).select("id");
  assert.equal(other.data.length, 0);
});
