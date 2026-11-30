// Side-effect-free helpers of create-accounts.mjs and reset-code.mjs.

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

/** Case- and whitespace-insensitive key for header fields and role names. */
function foldKeyword(text) {
  return text.trim().toLowerCase();
}

/**
 * Comparison key for personal names; "ADA  LOVELACE" and "Ada Lovelace" give the same key.
 * Lower-casing follows the Turkish locale (I to ı, İ to i), under which the names of existing
 * accounts were compared; another locale would stop them from matching.
 */
export function foldName(name) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr");
}

/**
 * Parses the team list. Header row `name;role` with an optional third column `code`; the separator
 * is `;` or `,`. Role is `member` or `admin`, an empty role meaning `member`; an empty code is later
 * replaced by a generated one. A single invalid row leaves `accounts` empty, so a list is applied
 * entirely or not at all. Error messages never contain an access code.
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

// 32 symbols, 5 bits each; 0, O, 1 and I are omitted as easily confused.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_GROUPS = 3;
const CODE_GROUP_LENGTH = 4;

/**
 * Random access code of three four-character groups, e.g. K7WM-3RXP-9TQD; entropy 12 × 5 = 60 bits.
 * Hyphens, spaces and case are ignored at sign-in. The default source is the operating system's
 * cryptographic generator.
 *
 * @param {(max: number) => number} [randomInt] Integer in [0, max).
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
 * Contents of the generated-codes file (`;`-separated). The file is not committed; each code is
 * handed to its owner separately.
 *
 * @param {{ fullName: string, role: "member" | "admin", code: string }[]} rows
 */
export function toCodeCsv(rows) {
  const lines = rows.map((row) => [row.fullName, row.role, row.code].map(csvField).join(";"));
  return `${["name;role;code", ...lines].join("\n")}\n`;
}

/** Local time as YYYYMMDD-HHMMSS for file names, e.g. 20261128-004512. */
export function timestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}
