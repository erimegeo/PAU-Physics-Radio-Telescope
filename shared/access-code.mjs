// Access code: a team member signs in to the app with this code alone; the code determines the account.
//
// Supabase Auth needs an identity (email) and a password. The code provides both: the password is
// the code itself, and the email is a non-existent address derived from the code. The derivation is
// used by the app (sign-in) and by the account scripts (sign-up); it lives in one file so the two
// never diverge.
//
// The derivation is a slow function (PBKDF2-SHA256, 600 000 iterations) so that, if the address
// list ever leaks, finding the codes by trial is expensive. This only slows an attacker down; it
// does not protect a short or guessable code.
//
// How strong a code must be is the team's decision: the system is a shared logbook for a small
// group and holds no secret data, so at least 8 characters was judged enough. The scripts still
// generate long random codes by default.

/** Minimum code length (spaces and hyphens do not count). */
export const MIN_CODE_LENGTH = 8;

/** Supabase Auth rejects passwords longer than 72 bytes; leave room for multi-byte characters. */
const MAX_CODE_LENGTH = 64;

// SALT and DOMAIN are frozen: they derive the sign-in identity of accounts that already exist.
// Changing either value would lock every existing account out.
const SALT = "radyoteleskop/giris-kodu/v1";
const ITERATIONS = 600_000;
const DOMAIN = "giris.radyoteleskop.invalid";

/**
 * Removes spelling differences from a code: spaces and hyphens are dropped, letters are upper-cased,
 * and different Unicode spellings of the same character are unified. "k7wm-3rxp" and "K7WM 3RXP"
 * are the same code.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeCode(text) {
  return text.normalize("NFKC").replace(/[\s-]+/g, "").toUpperCase();
}

/**
 * Returns the reason the code cannot be used, or `null` if it can.
 *
 * @param {string} text
 * @returns {string | null}
 */
export function codeProblem(text) {
  const length = [...normalizeCode(text)].length;
  if (length < MIN_CODE_LENGTH) return `Access code must be at least ${MIN_CODE_LENGTH} characters (spaces and hyphens do not count).`;
  if (length > MAX_CODE_LENGTH) return `Access code can be at most ${MAX_CODE_LENGTH} characters.`;
  return null;
}

/**
 * The Supabase Auth credentials for a code.
 *
 * @param {string} text
 * @returns {Promise<{ email: string, password: string }>}
 */
export async function credentialsFor(text) {
  const problem = codeProblem(text);
  if (problem) throw new Error(problem);

  const password = normalizeCode(text);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(SALT), iterations: ITERATIONS },
    key,
    128,
  );
  const id = Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { email: `${id}@${DOMAIN}`, password };
}
