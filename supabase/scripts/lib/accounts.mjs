// Pure parts of the account scripts: reading the team list, generating access codes, writing the codes file.

import { randomInt as cryptoRandomInt } from "node:crypto";
import { codeProblem, normalizeCode } from "../../../shared/access-code.mjs";

const MAX_NAME_LENGTH = 120;
const CODE_HEADER = "code";
const ROLES = new Map([
  ["", "member"],
  ["member", "member"],
  ["admin", "admin"],
]);
const HEADER_HELP = "the header row must be 'name;role' (optional third column: 'code').";

/** For comparing header fields and roles: ignores surrounding spaces and letter case. */
function foldKeyword(text) {
  return text.trim().toLowerCase();
}

/**
 * For telling whether two names refer to the same person: "ADA  LOVELACE" and "Ada Lovelace" are
 * the same. Uses Turkish case rules (I/ı, İ/i) so names of existing accounts keep matching.
 */
export function foldName(name) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr");
}

/**
 * Reads the team list. Format: header row `name;role`, separator `;` or `,`.
 * The role is `member` or `admin`; an empty role counts as `member`.
 * Optional third column `code`: if empty, the script generates a random code.
 * If any row has a problem, `accounts` is empty: either all accounts are created or none.
 * Error messages never contain an access code.
 *
 * @param {string} text
 * @returns {{ accounts: { fullName: string, role: "member" | "admin", code: string | null }[], errors: string[] }}
 */
export function parseTeamList(text) {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((content, index) => ({ content: content.trim(), number: index + 1 }))
    .filter((line) => line.content !== "" && !line.content.startsWith("#"));

  if (lines.length === 0) return { accounts: [], errors: ["The list contains no accounts."] };

  const [header, ...rows] = lines;
  const separator = header.content.includes(";") ? ";" : ",";
  const headerFields = header.content.split(separator).map(foldKeyword);
  const headerOk =
    headerFields[0] === "name" &&
    headerFields[1] === "role" &&
    (headerFields.length === 2 || (headerFields.length === 3 && headerFields[2] === CODE_HEADER));
  if (!headerOk) return { accounts: [], errors: [`Line ${header.number}: ${HEADER_HELP}`] };
  if (rows.length === 0) return { accounts: [], errors: ["The list contains no accounts."] };

  const accounts = [];
  const errors = [];
  const namesSeen = new Map();
  const codesSeen = new Map();

  for (const { content, number } of rows) {
    const [nameField = "", roleField = "", codeField = ""] = content.split(separator);
    const fullName = nameField.trim().replace(/\s+/g, " ");
    const role = ROLES.get(foldKeyword(roleField));
    const code = codeField.trim() === "" ? null : codeField.trim();
    const nameKey = foldName(fullName);
    const codeKey = code === null ? null : normalizeCode(code);

    if (fullName === "") {
      errors.push(`Line ${number}: name is empty.`);
    } else if ([...fullName].length > MAX_NAME_LENGTH) {
      errors.push(`Line ${number}: name is longer than ${MAX_NAME_LENGTH} characters.`);
    } else if (role === undefined) {
      errors.push(`Line ${number}: unknown role (${roleField.trim()}). Use 'member' or 'admin'.`);
    } else if (namesSeen.has(nameKey)) {
      errors.push(`Line ${number}: duplicate name (${fullName}), first seen on line ${namesSeen.get(nameKey)}.`);
    } else if (code !== null && codeProblem(code)) {
      errors.push(`Line ${number}: ${codeProblem(code)}`);
    } else if (codeKey !== null && codesSeen.has(codeKey)) {
      errors.push(`Line ${number}: access code is the same as on line ${codesSeen.get(codeKey)}; every account needs a different code.`);
    } else {
      namesSeen.set(nameKey, number);
      if (codeKey !== null) codesSeen.set(codeKey, number);
      accounts.push({ fullName, role, code });
    }
  }

  return errors.length > 0 ? { accounts: [], errors } : { accounts, errors };
}

// No characters that are easy to confuse: 0 and O, 1 and I. 32 symbols, 5 bits per character.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_GROUPS = 3;
const CODE_GROUP_LENGTH = 4;

/**
 * Random access code: three groups of four characters (e.g. K7WM-3RXP-9TQD), 60 bits.
 * Hyphens, spaces and letter case do not matter at sign-in.
 * The default source is the operating system's cryptographic generator.
 *
 * @param {(max: number) => number} [randomInt] Returns an integer from 0 up to max (exclusive).
 */
export function generateCode(randomInt = cryptoRandomInt) {
  const groups = [];
  for (let group = 0; group < CODE_GROUPS; group += 1) {
    let text = "";
    for (let i = 0; i < CODE_GROUP_LENGTH; i += 1) text += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    groups.push(text);
  }
  return groups.join("-");
}

function csvField(value) {
  return /[;"\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/**
 * The file of generated access codes. It is never committed; each code is passed to its owner separately.
 *
 * @param {{ fullName: string, role: "member" | "admin", code: string }[]} rows
 */
export function toCodeCsv(rows) {
  const lines = rows.map((row) => [row.fullName, row.role, row.code].map(csvField).join(";"));
  return `${["name;role;code", ...lines].join("\n")}\n`;
}

/** Timestamp used in file names: 20261128-004512. */
export function timestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}
