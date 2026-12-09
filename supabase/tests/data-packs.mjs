// Tests of the data-packs bucket, the public.data_packs table and public.activate_data_pack. The
// requests under test are made as an ordinary account and, if given, an admin; the service_role
// key only removes test data afterwards.
//
//   node --env-file=<URL and keys> --env-file=<test accounts> --test supabase/tests/data-packs.mjs
//
// Requires the same variables as supabase/tests/rls.mjs.

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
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

const BIN = { contentType: "application/octet-stream" };
const blob = (text) => new Blob([text], { type: "application/octet-stream" });

// Puts a row and its file in place as the service role.
async function seed(version, text = "RTPACK1\n") {
  const row = packRow(version);
  const inserted = await service.from("data_packs").insert(row).select("id").single();
  assert.equal(inserted.error, null);
  assert.equal((await service.storage.from(BUCKET).upload(row.storage_path, blob(text), BIN)).error, null);
  return { row, id: inserted.data.id };
}

before(async () => {
  A = await signIn("A");
});

after(async () => {
  await service.from("data_packs").delete().eq("name", NAME);
  if (paths.length) await service.storage.from(BUCKET).remove(paths);
});

test("1. a signed-out request reads no rows and downloads no file", async () => {
  const { row } = await seed(1);
  const anon = newClient();
  const { data, error } = await anon.from("data_packs").select("id").eq("name", NAME);
  assert.ok(error || data.length === 0);
  const download = await anon.storage.from(BUCKET).download(row.storage_path);
  assert.equal(download.error?.statusCode, "404");
});

test("2. a member reads packs and files", async () => {
  const { row } = await seed(2, "member reads");
  const seen = await A.client.from("data_packs").select("id").eq("storage_path", row.storage_path);
  assert.equal(seen.data.length, 1);
  const download = await A.client.storage.from(BUCKET).download(row.storage_path);
  assert.equal(download.error, null);
  assert.equal(await download.data.text(), "member reads");
});

test("3. a member cannot insert, update, delete or activate", async () => {
  const { id } = await seed(3);
  const insert = await A.client.from("data_packs").insert(packRow(4));
  assert.equal(insert.error?.code, "42501");
  const upd = await A.client.from("data_packs").update({ active: true }).eq("id", id).select("id");
  assert.equal(upd.error, null);
  assert.equal(upd.data.length, 0);
  const del = await A.client.from("data_packs").delete().eq("id", id).select("id");
  assert.equal(del.error, null);
  assert.equal(del.data.length, 0);
  const rpc = await A.client.rpc("activate_data_pack", { p_id: id });
  assert.equal(rpc.error?.code, "42501");
  const row = await service.from("data_packs").select("active").eq("id", id).single();
  assert.equal(row.data.active, false);
});

test("4. a member cannot upload, overwrite, move or remove a file", async () => {
  const { row } = await seed(5, "original");
  const fresh = `${NAME}/member.rtpack`;
  paths.push(fresh);
  const up = await A.client.storage.from(BUCKET).upload(fresh, blob("x"), BIN);
  assert.equal(up.error?.statusCode, "403");
  const over = await A.client.storage.from(BUCKET).upload(row.storage_path, blob("changed"), { ...BIN, upsert: true });
  assert.equal(over.error?.statusCode, "403");
  const move = await A.client.storage.from(BUCKET).move(row.storage_path, `${NAME}/moved.rtpack`);
  assert.notEqual(move.error, null);
  const rm = await A.client.storage.from(BUCKET).remove([row.storage_path]);
  assert.equal(rm.data.length, 0);
  const file = await service.storage.from(BUCKET).download(row.storage_path);
  assert.equal(await file.data.text(), "original");
});

test("5. the bucket accepts only octet-stream files", async () => {
  const path = `${NAME}/text.txt`;
  paths.push(path);
  const up = await service.storage.from(BUCKET).upload(path, new Blob(["x"], { type: "text/plain" }), { contentType: "text/plain" });
  assert.notEqual(up.error, null);
});

test("6. an admin inserts and activates; activating the second version deactivates the first", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const v1 = packRow(11);
  const v2 = packRow(12);
  const r1 = await admin.client.from("data_packs").insert(v1).select("id").single();
  const r2 = await admin.client.from("data_packs").insert(v2).select("id").single();
  assert.equal(r1.error, null);
  assert.equal(r2.error, null);
  const up = await admin.client.storage.from(BUCKET).upload(v1.storage_path, blob("RTPACK1\n"), BIN);
  assert.equal(up.error, null);

  assert.equal((await admin.client.rpc("activate_data_pack", { p_id: r1.data.id })).error, null);
  assert.equal((await admin.client.rpc("activate_data_pack", { p_id: r2.data.id })).error, null);
  const state = await service.from("data_packs").select("version, active").eq("name", NAME).in("version", [11, 12]).order("version");
  assert.deepEqual(state.data, [{ version: 11, active: false }, { version: 12, active: true }]);
});

test("7. a direct update that would make two versions active is rejected", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const a = await seed(21);
  const b = await seed(22);
  assert.equal((await admin.client.rpc("activate_data_pack", { p_id: a.id })).error, null);
  const upd = await admin.client.from("data_packs").update({ active: true }).eq("id", b.id);
  assert.equal(upd.error?.code, "23505");
});

test("8. an admin can overwrite, move and remove files", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const { row } = await seed(31, "original");
  const over = await admin.client.storage.from(BUCKET).upload(row.storage_path, blob("changed"), { ...BIN, upsert: true });
  assert.equal(over.error, null);
  const file = await service.storage.from(BUCKET).download(row.storage_path);
  assert.equal(await file.data.text(), "changed");
  const moved = `${NAME}/v31-moved.rtpack`;
  paths.push(moved);
  assert.equal((await admin.client.storage.from(BUCKET).move(row.storage_path, moved)).error, null);
  const rm = await admin.client.storage.from(BUCKET).remove([moved]);
  assert.equal(rm.data.length, 1);
});

test("9. an admin can update and delete rows", { skip: !HAS_ADMIN && "no admin account given" }, async () => {
  const admin = await signIn("ADMIN");
  const { id } = await seed(41);
  const upd = await admin.client.from("data_packs").update({ attribution: "Changed" }).eq("id", id).select("attribution");
  assert.equal(upd.data[0].attribution, "Changed");
  const del = await admin.client.from("data_packs").delete().eq("id", id).select("id");
  assert.equal(del.data.length, 1);
});

test("10. the service role can activate a pack (the upload script path)", async () => {
  const { id } = await seed(51);
  assert.equal((await service.rpc("activate_data_pack", { p_id: id })).error, null);
  const state = await service.from("data_packs").select("active").eq("id", id).single();
  assert.equal(state.data.active, true);
});

test("11. concurrent activations of two versions of one name leave exactly one active", async () => {
  const a = await seed(61);
  const b = await seed(62);
  const results = await Promise.all([a, b, a, b].map((p) => service.rpc("activate_data_pack", { p_id: p.id })));
  for (const r of results) assert.equal(r.error, null);
  const active = await service.from("data_packs").select("id").eq("name", NAME).eq("active", true);
  assert.equal(active.data.length, 1);
});

test("12. the upload script sends a pack in resumable chunks and registers it", async () => {
  // A valid ~13 MiB pack: magic, header length, JSON padded to a multiple of 8, random body.
  const json = JSON.stringify({ name: NAME, version: 71, kind: "hi-cube", source: { license: "CC BY 4.0", attribution: "Test" } });
  const padded = Buffer.from(json.padEnd(Math.ceil((json.length + 12) / 8) * 8 - 12, " "));
  const head = Buffer.alloc(12);
  head.write("RTPACK1\n");
  head.writeUInt32LE(padded.length, 8);
  const pack = Buffer.concat([head, padded, randomBytes(13 * 1024 * 1024 + 12345)]);
  const sha = createHash("sha256").update(pack).digest("hex");
  const dir = await mkdtemp(join(tmpdir(), "rtpack-"));
  const file = join(dir, "test.rtpack");
  const storagePath = `${NAME}/v71-${sha.slice(0, 8)}.rtpack`;
  paths.push(storagePath);
  try {
    await writeFile(file, pack);
    const run = await promisify(execFile)(process.execPath, ["supabase/scripts/upload-data-pack.mjs", file, "--resumable"], { env: process.env });
    assert.match(run.stdout, /resumable upload: 3 chunks/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const row = await service.from("data_packs").select("sha256, size_bytes, storage_path, active").eq("name", NAME).eq("version", 71).single();
  assert.deepEqual(row.data, { sha256: sha, size_bytes: pack.length, storage_path: storagePath, active: true });
  const download = await service.storage.from(BUCKET).download(storagePath);
  assert.equal(download.error, null);
  assert.equal(createHash("sha256").update(Buffer.from(await download.data.arrayBuffer())).digest("hex"), sha);
});

// A stand-in server that forwards everything to the local stack except the TUS endpoint, which it
// answers badly: "no-offset" 204 without Upload-Offset, "empty-offset" with an empty one, "stuck" a
// success that never advances the offset, "bad-location" no Location.
async function brokenTusServer(mode) {
  const offset = { "no-offset": {}, "empty-offset": { "Upload-Offset": "" }, stuck: { "Upload-Offset": "0" } }[mode] ?? {};
  const server = createServer(async (req, res) => {
    if (req.url.startsWith("/storage/v1/upload/resumable")) {
      req.resume();
      if (req.method === "POST") {
        res.writeHead(201, mode === "bad-location" ? {} : { Location: `/storage/v1/upload/resumable/fake` });
      } else {
        res.writeHead(req.method === "HEAD" ? 200 : 204, offset);
      }
      return res.end();
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = { ...req.headers };
    delete headers.host;
    const upstream = await fetch(URL + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

const BROKEN = {
  "no-offset": { version: 72, error: /invalid Upload-Offset \(null\)/ },
  "bad-location": { version: 73, error: /unusable upload location/ },
  "empty-offset": { version: 74, error: /invalid Upload-Offset \(\)/ },
  // Retried with backoff (1 + 2 + 4 + 8 s) until the attempts run out.
  stuck: { version: 75, error: /Upload failed at byte 0/ },
};
for (const [mode, { version, error }] of Object.entries(BROKEN)) {
  test(`13. the upload script refuses a resumable upload when the server answers badly (${mode})`, async () => {
    const json = JSON.stringify({ name: NAME, version, kind: "hi-cube", source: { license: "x", attribution: "x" } });
    const padded = Buffer.from(json.padEnd(Math.ceil((json.length + 12) / 8) * 8 - 12, " "));
    const head = Buffer.alloc(12);
    head.write("RTPACK1\n");
    head.writeUInt32LE(padded.length, 8);
    const dir = await mkdtemp(join(tmpdir(), "rtpack-"));
    const file = join(dir, "bad.rtpack");
    const server = await brokenTusServer(mode);
    try {
      await writeFile(file, Buffer.concat([head, padded, randomBytes(1000)]));
      const env = { ...process.env, SUPABASE_URL: `http://127.0.0.1:${server.address().port}` };
      // A script that loops instead of failing is killed and fails the test.
      const run = promisify(execFile)(process.execPath, ["supabase/scripts/upload-data-pack.mjs", file, "--resumable"], { env, timeout: 60_000 });
      await assert.rejects(run, error);
      const rows = await service.from("data_packs").select("id").eq("name", NAME).eq("version", version);
      assert.equal(rows.data.length, 0);
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("14. a member's signed link serves a byte range, as a resumed app download asks", async () => {
  const { row } = await seed(6, "0123456789abcdef");
  const signed = await A.client.storage.from(BUCKET).createSignedUrl(row.storage_path, 60);
  assert.equal(signed.error, null);
  const response = await fetch(signed.data.signedUrl, { headers: { Range: "bytes=10-" } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 10-15/16");
  assert.equal(await response.text(), "abcdef");
});
