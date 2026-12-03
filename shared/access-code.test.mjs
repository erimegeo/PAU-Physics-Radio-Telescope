import { pbkdf2Sync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codeProblem, credentialsFor, MIN_CODE_LENGTH, normalizeCode } from "./access-code.mjs";

describe("normalizeCode", () => {
  it("ignores spaces, hyphens and letter case", () => {
    expect(normalizeCode("  k7wm-3rxp-9tqd ")).toBe("K7WM3RXP9TQD");
    expect(normalizeCode("K7WM 3RXP 9TQD")).toBe("K7WM3RXP9TQD");
    expect(normalizeCode("k7wm3rxp9tqd")).toBe("K7WM3RXP9TQD");
  });

  it("unifies different spellings that look the same", () => {
    // NFKC maps full-width digits and combining sequences to one canonical form.
    expect(normalizeCode("１２３４abcd")).toBe("1234ABCD");
    expect(normalizeCode("cafe\u0301-code")).toBe(normalizeCode("caf\u00e9-code"));
  });
});

describe("codeProblem", () => {
  it("rejects a short code; spaces and hyphens do not count towards the length", () => {
    expect(MIN_CODE_LENGTH).toBe(6);
    expect(codeProblem("12345")).toMatch(/at least 6 characters/);
    expect(codeProblem("12-34 5")).toMatch(/at least 6 characters/);
    expect(codeProblem("")).toMatch(/at least 6 characters/);
    expect(codeProblem("123456")).toBeNull();
    expect(codeProblem("12345678")).toBeNull();
    expect(codeProblem("K7WM-3RXP-9TQD")).toBeNull();
  });

  it("rejects a code that is too long", () => {
    expect(codeProblem("a".repeat(65))).toMatch(/at most 64 characters/);
    expect(codeProblem("a".repeat(64))).toBeNull();
  });
});

describe("credentialsFor", () => {
  it("uses the code itself as the password and derives the address from it", async () => {
    const credentials = await credentialsFor("k7wm-3rxp-9tqd");
    expect(credentials.password).toBe("K7WM3RXP9TQD");
    expect(credentials.email).toMatch(/^[0-9a-f]{32}@giris\.radyoteleskop\.invalid$/);
  });

  it("maps every spelling of a code to the same account and a different code to a different one", async () => {
    const a = await credentialsFor("K7WM-3RXP-9TQD");
    const b = await credentialsFor(" k7wm 3rxp 9tqd ");
    const c = await credentialsFor("K7WM-3RXP-9TQE");
    expect(b).toEqual(a);
    expect(c.email).not.toBe(a.email);
  });

  it("derives with PBKDF2-SHA256, 600 000 iterations and the fixed salt (matches an independent computation)", async () => {
    // Reference value from node:crypto; salt and domain are the frozen values of existing accounts.
    const expected = pbkdf2Sync("K7WM3RXP9TQD", "radyoteleskop/giris-kodu/v1", 600_000, 16, "sha256").toString("hex");
    expect((await credentialsFor("K7WM-3RXP-9TQD")).email).toBe(`${expected}@giris.radyoteleskop.invalid`);
  });

  it("throws on an invalid code", async () => {
    await expect(credentialsFor("short")).rejects.toThrow(/at least 6 characters/);
  });
});
