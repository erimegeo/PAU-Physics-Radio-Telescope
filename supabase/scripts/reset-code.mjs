#!/usr/bin/env node
// Changes a team member's access code (the code was forgotten or leaked, or the member wants their own).
//
//   node --env-file=supabase/scripts/dev.local.env supabase/scripts/reset-code.mjs "Full Name"                  generates a new random code
//   node --env-file=supabase/scripts/dev.local.env supabase/scripts/reset-code.mjs "Full Name" --ask            asks for the code at the keyboard
//   node --env-file=supabase/scripts/dev.local.env supabase/scripts/reset-code.mjs "Full Name" --code=<code>    takes the code from the command line
//
// Without a flag it generates a new random code and writes it to `access-codes-<date>.local.csv`,
// which is never committed. With `--ask` it asks for the new code at the keyboard without showing
// it on screen; the code is not written to any file or to the shell history. A code given with
// `--code=` stays in the shell history.
// The old code stops working at once. The member's observations and role do not change.
//
// Environment variables: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.

import { writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";
import { codeProblem, credentialsFor, normalizeCode } from "../../shared/access-code.mjs";
import { foldName, generateCode, timestamp, toCodeCsv } from "./lib/accounts.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Reads one line from the keyboard without showing what is typed. */
function askHidden(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) fail("--ask only works in an interactive terminal.");
    stdout.write(question);
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (character === "\u0003") process.exit(130);
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else value += character;
      }
    };
    stdin.on("data", onData);
  });
}

const args = process.argv.slice(2);
const ask = args.includes("--ask");
const given = args.find((arg) => arg.startsWith("--code="))?.slice("--code=".length) ?? null;
const name = args.find((arg) => !arg.startsWith("--"));
if (!name || (ask && given !== null)) {
  fail('Usage: node --env-file=<env file> supabase/scripts/reset-code.mjs "Full Name" [--ask | --code=<code>]');
}

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) fail("The SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables are required.");

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: profiles, error: profilesError } = await admin.from("profiles").select("id, full_name, role");
if (profilesError) fail(`Could not read the accounts: ${profilesError.message}`);
const matches = profiles.filter((profile) => foldName(profile.full_name) === foldName(name));
if (matches.length === 0) fail(`No account with this name: ${name}`);
if (matches.length > 1) fail(`More than one account has this name (${matches.length}); fix it in Supabase Studio.`);
const [profile] = matches;

let code;
if (ask) {
  code = await askHidden("New access code: ");
  const problem = codeProblem(code);
  if (problem) fail(problem);
  if (normalizeCode(await askHidden("New access code (again): ")) !== normalizeCode(code)) fail("The two entries do not match; the code was not changed.");
} else if (given !== null) {
  code = given;
  const problem = codeProblem(code);
  if (problem) fail(problem);
} else {
  code = generateCode();
}

const credentials = await credentialsFor(code);
const { error } = await admin.auth.admin.updateUserById(profile.id, {
  email: credentials.email,
  password: credentials.password,
  email_confirm: true,
});
if (error) {
  const taken = error.code === "email_exists" || /already been registered/i.test(error.message);
  fail(taken ? "This access code is already used by another account; choose a different code." : `Could not change the code: ${error.message}`);
}

console.log(`Access code changed: ${profile.full_name}`);
if (!ask && given === null) {
  const codeFile = path.join(import.meta.dirname, `access-codes-${timestamp(new Date())}.local.csv`);
  await writeFile(codeFile, toCodeCsv([{ fullName: profile.full_name, role: profile.role, code }]), { flag: "wx", mode: 0o600 });
  console.log(`New code: ${codeFile}`);
  console.log("Do not commit this file; pass the code to its owner, then delete the file.");
}
