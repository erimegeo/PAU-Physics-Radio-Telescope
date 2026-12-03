// Supabase Auth credentials derived from a team member's access code.
//
// Supabase Auth requires an email and a password, whereas members sign in with a single code. The
// password is the normalized code; the email is the non-routable address <h>@DOMAIN, where h is
// PBKDF2-HMAC-SHA256(code, SALT, 600 000 iterations) truncated to 128 bits, in hex (RFC 8018). The
// app (sign-in) and the account scripts (sign-up) share this module, so the two derivations agree.
//
// The iteration count makes an exhaustive search over codes expensive should the address list leak.
// It slows an attacker down but gives no protection to a short or guessable code.
//
// The minimum length of 6 characters is a team decision (lowered from 8 on 3 December 2026): the
// database is a shared logbook of a small group and holds no confidential data. The scripts
// generate 60-bit random codes by default.

/** Minimum code length [characters], counted after normalization (spaces and hyphens excluded). */
export const MIN_CODE_LENGTH = 6;

/** Maximum code length [characters]. Supabase Auth rejects passwords over 72 bytes; the margin is for multi-byte characters. */
const MAX_CODE_LENGTH = 64;

// SALT and DOMAIN are frozen. The sign-in email of every existing account is derived from them, and
// a change to either value would lock all existing accounts out.
const SALT = "radyoteleskop/giris-kodu/v1";
const ITERATIONS = 600_000;
const DOMAIN = "giris.radyoteleskop.invalid";

/**
 * Canonical form of a code: NFKC normalization, whitespace and hyphens removed, upper case.
 * "k7wm-3rxp" and "K7WM 3RXP" give the same code.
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
 * Supabase Auth credentials (derived email and password) for a code. Throws if `codeProblem`
 * rejects the code.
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
