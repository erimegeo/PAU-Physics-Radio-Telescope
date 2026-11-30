import { describe, expect, it } from "vitest";
import { codeProblem } from "../../../shared/access-code.mjs";
import { foldName, generateCode, parseTeamList, toCodeCsv } from "./accounts.mjs";

const HEADER_ERROR = "Line 1: the header row must be 'name;role' (optional third column: 'code').";

describe("parseTeamList", () => {
  it("reads semicolon- and comma-separated lists", () => {
    const semicolon = parseTeamList("name;role\nAda Lovelace;member\nAlan Turing;admin\n");
    expect(semicolon.errors).toEqual([]);
    expect(semicolon.accounts).toEqual([
      { fullName: "Ada Lovelace", role: "member", code: null },
      { fullName: "Alan Turing", role: "admin", code: null },
    ]);

    const comma = parseTeamList("name,role\r\n Ada Lovelace , member\r\n");
    expect(comma.errors).toEqual([]);
    expect(comma.accounts).toEqual([{ fullName: "Ada Lovelace", role: "member", code: null }]);
  });

  it("ignores empty lines, comment lines and a byte order mark at the start of the file", () => {
    const result = parseTeamList("\uFEFFname;role\n\n# test accounts\nPerson A;member\n\n");
    expect(result.errors).toEqual([]);
    expect(result.accounts).toHaveLength(1);
  });

  it("accepts upper-case role and header spellings; an empty role means member", () => {
    const result = parseTeamList("Name;ROLE\nA;Member\nB;ADMIN\nC;admin\nD;\nE;member\nF\n");
    expect(result.errors).toEqual([]);
    expect(result.accounts.map((account) => account.role)).toEqual(["member", "admin", "admin", "member", "member", "member"]);
  });

  it("reads the access code from the optional third column", () => {
    for (const header of ["name;role;code", "Name;Role;Code"]) {
      const result = parseTeamList(`${header}\nAda Lovelace;member;blue cat walks early\nAlan Turing;member;\n`);
      expect(result.errors).toEqual([]);
      expect(result.accounts).toEqual([
        { fullName: "Ada Lovelace", role: "member", code: "blue cat walks early" },
        { fullName: "Alan Turing", role: "member", code: null },
      ]);
    }
  });

  it("reports every problem with its line number, never prints a code and lets no account through", () => {
    const result = parseTeamList(
      [
        "name;role;code",
        ";member;",
        "Role Problem;boss;",
        "Ada Lovelace;member;",
        "ADA LOVELACE;member;",
        "Short Code;member;1234567",
        "First Code;member;K7WM-3RXP-9TQD",
        "Same Code;member;k7wm 3rxp 9tqd",
        `${"a".repeat(121)};member;`,
      ].join("\n"),
    );
    expect(result.accounts).toEqual([]);
    expect(result.errors).toEqual([
      "Line 2: name is empty.",
      "Line 3: unknown role (boss). Use 'member' or 'admin'.",
      "Line 5: duplicate name (ADA LOVELACE), first seen on line 4.",
      "Line 6: Access code must be at least 8 characters (spaces and hyphens do not count).",
      "Line 8: access code is the same as on line 7; every account needs a different code.",
      "Line 9: name is longer than 120 characters.",
    ]);
    expect(result.errors.join(" ")).not.toMatch(/K7WM|1234567/);
  });

  it("accepts a short numeric code for an admin too (team decision: 8 characters are enough)", () => {
    const result = parseTeamList("name;role;code\nAda Lovelace;admin;12345678\n");
    expect(result.errors).toEqual([]);
    expect(result.accounts).toEqual([{ fullName: "Ada Lovelace", role: "admin", code: "12345678" }]);
  });

  it("rejects a header with other or unknown columns", () => {
    expect(parseTeamList("name;email;role\nA;a@example.com;member\n").errors).toEqual([HEADER_ERROR]);
    expect(parseTeamList("name;role;password\nA;member;12345678\n").errors).toEqual([HEADER_ERROR]);
  });

  it("accepts only the English header and role names", () => {
    expect(parseTeamList("ad;rol\nA;uye\n").errors).toEqual([HEADER_ERROR]);
    expect(parseTeamList("name;role\nA;uye\n").errors).toEqual(["Line 2: unknown role (uye). Use 'member' or 'admin'."]);
  });

  it("says so when the header row is missing or the list is empty", () => {
    expect(parseTeamList("Ada Lovelace;member\n").errors).toEqual([HEADER_ERROR]);
    expect(parseTeamList("name;role\n").errors).toEqual(["The list contains no accounts."]);
    expect(parseTeamList("").errors).toEqual(["The list contains no accounts."]);
  });
});

describe("foldName", () => {
  it("removes letter case and spacing differences", () => {
    expect(foldName("  ADA   LOVELACE ")).toBe("ada lovelace");
    expect(foldName("Ada Lovelace")).toBe("ada lovelace");
  });

  it("follows Turkish case rules for dotted and dotless I", () => {
    expect(foldName("İREM IŞIK")).toBe("irem ışık");
  });
});

describe("generateCode", () => {
  it("avoids easily confused characters and produces three groups of four", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(codeProblem(code)).toBeNull();
    }
  });

  it("uses the given random number source", () => {
    let calls = 0;
    const code = generateCode((max) => {
      expect(max).toBe(32);
      calls += 1;
      return calls - 1;
    });
    expect(code).toBe("ABCD-EFGH-JKLM");
    expect(calls).toBe(12);
  });

  it("produces different codes on consecutive calls", () => {
    expect(generateCode()).not.toBe(generateCode());
  });
});

describe("toCodeCsv", () => {
  it("writes the header and rows and quotes a field that contains the separator", () => {
    const csv = toCodeCsv([
      { fullName: "Ada Lovelace", role: "member", code: "ABCD-EFGH-JKLM" },
      { fullName: 'Turing; "Alan"', role: "admin", code: "NPQR-STUV-WXYZ" },
    ]);
    expect(csv).toBe('name;role;code\nAda Lovelace;member;ABCD-EFGH-JKLM\n"Turing; ""Alan""";admin;NPQR-STUV-WXYZ\n');
  });
});
