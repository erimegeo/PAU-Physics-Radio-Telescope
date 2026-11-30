#!/usr/bin/env node
// Creates the team's accounts.
//
//   node --env-file=supabase/scripts/dev.local.env supabase/scripts/create-accounts.mjs <team.csv>
//
// A team member signs in to the app with an access code alone; the code determines the account.
// The list has the format `name;role`. If no code is given, the script generates a random one
// (recommended). If a code is given in the third column, that code is used.
//
// Environment variables: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The latter bypasses every
// access rule in the database; keep it only on the computer of the person running this script, in
// a file that is never committed.
//
// A person who already has an account with the same name is skipped. Generated codes are written to
// `access-codes-<date>.local.csv` in this folder, which is never committed. No code or key is
// printed to the screen.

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
    // The code determines the account, so the same code cannot be given to a second account.
    const taken = error.code === "email_exists" || /already been registered/i.test(error.message);
    failures.push(`${account.fullName}: ${taken ? "this access code is already used by another account; choose a different code." : error.message}`);
    continue;
  }
  created += 1;
  if (account.code === null) generated.push({ fullName: account.fullName, role: account.role, code });

  // The database trigger creates the profile row with the 'member' role; admins are promoted here.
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
  // 'wx': never overwrites an existing file. 0600: readable by the file owner only.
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
