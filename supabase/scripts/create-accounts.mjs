#!/usr/bin/env node
// Creates the team accounts in Supabase Auth from a team list.
//
//   node --env-file=supabase/scripts/dev.local.env supabase/scripts/create-accounts.mjs <team.csv>
//
// Members sign in with an access code alone, from which the account identity is derived
// (shared/access-code.mjs). The list has the columns `name;role` and optionally `code`; a row
// without a code is given a random one, which is the preferred practice.
//
// Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The service-role key bypasses all row-level
// security and is kept only on the operator's machine, in a file that is not committed.
//
// Names that already have an account are skipped. Generated codes are written to
// `access-codes-<date>.local.csv` in this directory (not committed); no code or key is printed.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";
import { credentialsFor } from "../../shared/access-code.mjs";
import { foldName, generateCode, parseTeamList, timestamp, toCodeCsv } from "./lib/accounts.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const listPath = process.argv[2];
if (!listPath) fail("Usage: node --env-file=<env file> supabase/scripts/create-accounts.mjs <team.csv>");

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) fail("The SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables are required.");

let listText;
try {
  listText = await readFile(listPath, "utf8");
} catch (error) {
  fail(`Could not read the list (${listPath}): ${error.message}`);
}

const { accounts, errors } = parseTeamList(listText);
if (errors.length > 0) fail(`The list has problems, no account was created:\n${errors.map((line) => `  ${line}`).join("\n")}`);

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: profiles, error: profilesError } = await admin.from("profiles").select("full_name");
if (profilesError) fail(`Could not read the existing accounts: ${profilesError.message}`);
const existingNames = new Set(profiles.map((profile) => foldName(profile.full_name)));

const generated = [];
const failures = [];
let created = 0;
let skipped = 0;

for (const account of accounts) {
  if (existingNames.has(foldName(account.fullName))) {
    skipped += 1;
    continue;
  }

  const code = account.code ?? generateCode();
  const credentials = await credentialsFor(code);
  const { data, error } = await admin.auth.admin.createUser({
    email: credentials.email,
    password: credentials.password,
    email_confirm: true,
    user_metadata: { full_name: account.fullName },
  });
  if (error) {
    // The email is derived from the code, so an existing email means the code is already in use.
    const taken = error.code === "email_exists" || /already been registered/i.test(error.message);
    failures.push(`${account.fullName}: ${taken ? "this access code is already used by another account; choose a different code." : error.message}`);
    continue;
  }
  created += 1;
  if (account.code === null) generated.push({ fullName: account.fullName, role: account.role, code });

  // The on_auth_user_created trigger inserts the profile as 'member'; admins are promoted here.
  if (account.role === "admin") {
    const { data: rows, error: roleError } = await admin.from("profiles").update({ role: "admin" }).eq("id", data.user.id).select("id");
    if (roleError || rows.length !== 1) {
      failures.push(`${account.fullName}: account created but the admin role could not be set (${roleError?.message ?? "profile not found"}).`);
    }
  }
}

let codeFile = null;
if (generated.length > 0) {
  codeFile = path.join(import.meta.dirname, `access-codes-${timestamp(new Date())}.local.csv`);
  // Flag 'wx' refuses to overwrite an existing file; mode 0600 restricts access to the owner.
  await writeFile(codeFile, toCodeCsv(generated), { flag: "wx", mode: 0o600 });
}

console.log(`Accounts created: ${created}`);
console.log(`Skipped (an account with the same name exists): ${skipped}`);
if (codeFile) {
  console.log(`Generated access codes: ${codeFile}`);
  console.log("Do not commit this file; pass each code to its owner separately, then delete the file.");
}
if (failures.length > 0) {
  console.error(`Failed: ${failures.length}`);
  for (const line of failures) console.error(`  ${line}`);
  process.exit(1);
}
