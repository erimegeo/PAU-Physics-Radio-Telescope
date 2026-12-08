#!/usr/bin/env node
// Uploads a data pack (.rtpack) to the 'data-packs' bucket, registers it in public.data_packs and
// makes it the active version of its name.
//
//   node --env-file=supabase/scripts/admin.local.env supabase/scripts/upload-data-pack.mjs <file.rtpack>
//
// Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see create-accounts.mjs). Object path:
// <name>/v<version>-<first 8 hex of sha256>.rtpack.
// If the same name and version are already registered with the same SHA-256, the pack is only
// activated (the file is uploaded again if it is missing); with a different SHA-256 it is refused.
// activate_data_pack accepts the service role as well as admins.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";
import { parsePackHeader } from "../../scripts/lib/pack-header.mjs";

const BUCKET = "data-packs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const file = process.argv[2];
if (!file) fail("Usage: node --env-file=<env file> supabase/scripts/upload-data-pack.mjs <file.rtpack>");
const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) fail("The SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables are required.");

const bytes = new Uint8Array(await readFile(file).catch((error) => fail(`Could not read ${file}: ${error.message}`)));
let header;
try {
  header = parsePackHeader(bytes);
} catch (error) {
  fail(`${file}: ${error.message}`);
}
const sha256 = createHash("sha256").update(bytes).digest("hex");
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

const upload = await admin.storage.from(BUCKET).upload(storagePath, bytes, { contentType: "application/octet-stream", upsert: false });
// The storage API answers 409 (statusCode "409") when the object already exists.
const alreadyThere = String(upload.error?.statusCode ?? upload.error?.status) === "409";
if (upload.error && !alreadyThere) fail(`Upload failed: ${upload.error.message}`);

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
      size_bytes: bytes.length,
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
console.log(`${header.name} v${header.version} is active (${bytes.length} bytes, sha256 ${sha256}, ${storagePath}).`);
