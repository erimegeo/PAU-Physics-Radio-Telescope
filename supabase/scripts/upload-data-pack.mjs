#!/usr/bin/env node
// Uploads a data pack (.rtpack) to the 'data-packs' bucket, registers it in public.data_packs and
// makes it the active version of its name.
//
//   node --env-file=supabase/scripts/admin.local.env supabase/scripts/upload-data-pack.mjs <file.rtpack> [--resumable]
//
// Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see create-accounts.mjs). Object path:
// <name>/v<version>-<first 8 hex of sha256>.rtpack.
// If the same name and version are already registered with the same SHA-256, the pack is only
// activated (the file is uploaded again if it is missing); with a different SHA-256 it is refused.
// activate_data_pack accepts the service role as well as admins.
// Files over 50 MiB (or with --resumable) go through the storage TUS endpoint in 6 MiB chunks:
// Cloudflare in front of the server accepts at most 100 MB per request, and a dropped chunk is
// resumed from the offset the server reports. The file is never read whole into memory.

import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";
import { parsePackHeader } from "../../scripts/lib/pack-header.mjs";

const BUCKET = "data-packs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const CHUNK = 6 * 1024 * 1024;
const TUS_THRESHOLD = 50 * 1024 * 1024;
const MAX_ATTEMPTS = 5;

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) fail("Usage: node --env-file=<env file> supabase/scripts/upload-data-pack.mjs <file.rtpack> [--resumable]");
const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) fail("The SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables are required.");

const handle = await open(file).catch((error) => fail(`Could not read ${file}: ${error.message}`));
const size = (await handle.stat()).size;
let header;
try {
  // Only the head is needed for the header: 12 fixed bytes, then the JSON whose length is in them.
  const fixed = Buffer.alloc(12);
  await handle.read(fixed, 0, 12, 0);
  const headLength = Math.min(12 + fixed.readUInt32LE(8), size);
  if (headLength > 16 * 1024 * 1024) fail(`${file}: the pack header is implausibly large.`);
  const head = Buffer.alloc(headLength);
  await handle.read(head, 0, headLength, 0);
  header = parsePackHeader(head);
} catch (error) {
  fail(`${file}: ${error.message}`);
}
const hash = createHash("sha256");
for await (const piece of handle.createReadStream({ start: 0, autoClose: false })) hash.update(piece);
const sha256 = hash.digest("hex");
const storagePath = `${header.name}/v${header.version}-${sha256.slice(0, 8)}.rtpack`;

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: existing, error: lookupError } = await admin
  .from("data_packs")
  .select("id, sha256, storage_path")
  .eq("name", header.name)
  .eq("version", header.version)
  .maybeSingle();
if (lookupError) fail(`Could not look up the pack: ${lookupError.message}`);
if (existing && existing.sha256 !== sha256) {
  fail(`${header.name} v${header.version} is already registered with different content (sha256 ${existing.sha256.slice(0, 8)}…). Raise the version.`);
}

const resumable = args.includes("--resumable") || size > TUS_THRESHOLD;
let alreadyThere;
if (resumable) {
  alreadyThere = await uploadResumable();
} else {
  const bytes = await readFile(file);
  const upload = await admin.storage.from(BUCKET).upload(storagePath, bytes, { contentType: "application/octet-stream", upsert: false });
  // The storage API answers 409 (statusCode "409") when the object already exists.
  alreadyThere = String(upload.error?.statusCode ?? upload.error?.status) === "409";
  if (upload.error && !alreadyThere) fail(`Upload failed: ${upload.error.message}`);
}

// TUS per Supabase "Resumable Uploads". Returns true if the object already exists.
async function uploadResumable() {
  const base = `${url.replace(/\/$/, "")}/storage/v1/upload/resumable`;
  const auth = { Authorization: `Bearer ${serviceKey}`, "Tus-Resumable": "1.0.0" };
  const b64 = (v) => Buffer.from(v).toString("base64");
  const created = await fetch(base, {
    method: "POST",
    headers: {
      ...auth,
      "Upload-Length": String(size),
      "Upload-Metadata": `bucketName ${b64(BUCKET)},objectName ${b64(storagePath)},contentType ${b64("application/octet-stream")},cacheControl ${b64("3600")}`,
      "x-upsert": "false",
    },
  });
  if (created.status === 409) return true;
  if (created.status !== 201) fail(`Upload failed: could not start the resumable upload (${created.status} ${await created.text()}).`);
  const location = created.headers.get("location") ?? "";
  const marker = "/upload/resumable/";
  if (!location.includes(marker) || location.endsWith(marker)) fail(`Upload failed: the server sent an unusable upload location ("${location}").`);
  const uploadUrl = `${base}/${location.slice(location.indexOf(marker) + marker.length)}`;
  const readOffset = (response) => {
    const header = response.headers.get("upload-offset");
    // Digits only: Number("") and Number(" ") are 0.
    const value = /^\d+$/.test(header ?? "") ? Number(header) : NaN;
    if (!Number.isSafeInteger(value) || value > size) fail(`Upload failed: the server sent an invalid Upload-Offset (${header}).`);
    return value;
  };
  const buffer = Buffer.alloc(CHUNK);
  let offset = 0;
  let chunks = 0;
  let failures = 0;
  while (offset < size) {
    const length = Math.min(CHUNK, size - offset);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    if (bytesRead !== length) fail(`Could not read ${file} at byte ${offset}: short read (${bytesRead} of ${length}).`);
    let response;
    try {
      response = await fetch(uploadUrl, {
        method: "PATCH",
        headers: { ...auth, "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
        body: buffer.subarray(0, length),
      });
    } catch (error) {
      response = { ok: false, status: error.message };
    }
    if (response.ok) {
      const next = readOffset(response);
      if (next > offset) {
        offset = next;
        chunks += 1;
        failures = 0;
        continue;
      }
      // A success that stores nothing would otherwise repeat forever; it counts as a failure.
      response = { ok: false, status: `${response.status} without progress` };
    }
    // Permanent client errors fail at once. 409 (offset mismatch) and 423 (locked) are retried
    // after a HEAD, as are 5xx and network errors.
    if ([400, 401, 403, 404, 413].includes(response.status)) fail(`Upload failed at byte ${offset} (${response.status}).`);
    failures += 1;
    if (failures >= MAX_ATTEMPTS) fail(`Upload failed at byte ${offset} (${response.status}).`);
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (failures - 1)));
    // Resume: ask the server how far it got and continue from there.
    const head = await fetch(uploadUrl, { method: "HEAD", headers: auth }).catch(() => null);
    if (head?.ok) offset = readOffset(head);
  }
  if (offset !== size) fail(`Upload failed: the server holds ${offset} of ${size} bytes.`);
  console.log(`resumable upload: ${chunks} chunks of up to 6 MiB.`);
  return false;
}

let id = existing?.id;
if (!id) {
  const { data, error } = await admin
    .from("data_packs")
    .insert({
      name: header.name,
      version: header.version,
      kind: header.kind,
      header,
      license: header.source.license,
      attribution: header.source.attribution,
      size_bytes: size,
      sha256,
      storage_path: storagePath,
    })
    .select("id")
    .single();
  if (error) fail(`Could not register the pack: ${error.message}`);
  id = data.id;
}

const { data: current } = await admin.from("data_packs").select("version").eq("name", header.name).eq("active", true).maybeSingle();
if (current && current.version > header.version) {
  console.warn(`Warning: this is a downgrade, v${current.version} is active and v${header.version} replaces it.`);
}

const { error: activateError } = await admin.rpc("activate_data_pack", { p_id: id });
if (activateError) fail(`Could not activate the pack: ${activateError.message}`);
console.log(`${header.name} v${header.version} is active (${size} bytes, sha256 ${sha256}, ${storagePath}).`);
