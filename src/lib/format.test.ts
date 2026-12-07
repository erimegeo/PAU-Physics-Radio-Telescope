import { describe, expect, it } from "vitest";
import { formatInput, formatNumber, parseNumber } from "./format";

describe("parseNumber", () => {
  it("accepts a decimal point", () => {
    expect(parseNumber("0.40")).toBe(0.4);
    expect(parseNumber("1420.405")).toBe(1420.405);
    expect(parseNumber("1.5")).toBe(1.5);
    expect(parseNumber("24")).toBe(24);
  });

  it("ignores leading and trailing whitespace", () => {
    expect(parseNumber("  3.0 ")).toBe(3);
  });

  it("reads signed and fraction-only numbers", () => {
    expect(parseNumber("-0.1")).toBe(-0.1);
    expect(parseNumber("+2")).toBe(2);
    expect(parseNumber(".5")).toBe(0.5);
    expect(parseNumber("3.")).toBe(3);
  });

  it("rejects a decimal comma or thousands separator", () => {
    expect(parseNumber("0,40")).toBeNull();
    expect(parseNumber("1,420")).toBeNull();
    expect(parseNumber("1,420.5")).toBeNull();
  });

  it("returns null for empty or non-numeric text", () => {
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("   ")).toBeNull();
    expect(parseNumber("abc")).toBeNull();
    expect(parseNumber("1.2.3")).toBeNull();
    expect(parseNumber("3 m")).toBeNull();
    expect(parseNumber(".")).toBeNull();
    expect(parseNumber("1e3")).toBeNull();
  });
});

describe("formatNumber", () => {
  it("uses a decimal point", () => {
    expect(formatNumber(468.75, 1)).toBe("468.8");
    expect(formatNumber(1.2, 3)).toBe("1.200");
    expect(formatNumber(30.4009, 1)).toBe("30.4");
  });

  it("removes floating-point residue before rounding", () => {
    expect(formatNumber(468.74999999999994, 1)).toBe("468.8");
    expect(formatNumber(300.00000000000006, 1)).toBe("300.0");
  });

  it("adds no thousands separator", () => {
    expect(formatNumber(1442.51, 1)).toBe("1442.5");
  });

  it("gives an integer with zero decimals", () => {
    expect(formatNumber(24, 0)).toBe("24");
  });
});

describe("formatInput", () => {
  it("drops unneeded zeros and uses a decimal point", () => {
    expect(formatInput(3)).toBe("3");
    expect(formatInput(0.4)).toBe("0.4");
    expect(parseNumber(formatInput(1420.405))).toBe(1420.405);
  });
});

import { formatBytes, formatClock, formatDate, formatDateTime, formatDuration, secondsBetween } from "./format";

describe("formatClock", () => {
  it("writes minutes and seconds, with hours when needed", () => {
    expect(formatClock(7)).toBe("0:07");
    expect(formatClock(200.4)).toBe("3:20");
    expect(formatClock(3900)).toBe("1:05:00");
    expect(formatClock(-3)).toBe("0:00");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});

describe("formatDuration", () => {
  it("writes seconds, minutes and hours", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(0.5)).toBe("0.5 s");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(200)).toBe("3 min 20 s");
    expect(formatDuration(3600)).toBe("1 h");
    expect(formatDuration(3900)).toBe("1 h 5 min");
    expect(formatDuration(-1)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
  });
});

describe("formatBytes", () => {
  it("writes in multiples of 1024", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(8192)).toBe("8.0 KB");
    expect(formatBytes(16384)).toBe("16 KB");
    expect(formatBytes(1_258_291)).toBe("1.2 MB");
    expect(formatBytes(52_428_800)).toBe("50.0 MB");
    expect(formatBytes(524_288_000)).toBe("500 MB");
  });
});

describe("formatDateTime", () => {
  it("writes a short, unambiguous date and 24-hour time", () => {
    expect(formatDateTime("2026-11-27T19:05:00Z", "UTC")).toBe("27 Nov 2026, 19:05");
    expect(formatDateTime("2026-11-27T19:05:00Z", "Europe/Istanbul")).toBe("27 Nov 2026, 22:05");
    expect(formatDateTime("2026-11-27T19:05:00+00:00", "UTC")).toBe("27 Nov 2026, 19:05");
    expect(formatDateTime("2026-09-03T00:07:00Z", "UTC")).toBe("3 Sep 2026, 00:07");
    expect(formatDateTime("invalid")).toBe("");
  });

  it("ends in HH:MM so the time can be cut off the end", () => {
    expect(formatDateTime("2026-11-27T19:05:00Z", "UTC").slice(-5)).toBe("19:05");
  });
});

describe("formatDate", () => {
  it("writes the calendar date without the time", () => {
    expect(formatDate("2026-12-03T10:00:00Z", "UTC")).toBe("3 Dec 2026");
    expect(formatDate("2026-11-27T22:30:00Z", "Europe/Istanbul")).toBe("28 Nov 2026");
    expect(formatDate("invalid")).toBe("");
  });
});

describe("secondsBetween", () => {
  it("returns the time between two instants", () => {
    expect(secondsBetween("2026-11-27T19:00:00Z", "2026-11-27T19:00:03.500Z")).toBe(3.5);
  });
});
