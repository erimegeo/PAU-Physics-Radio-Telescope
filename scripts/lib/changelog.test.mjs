import { describe, expect, it } from "vitest";
import { changelogSection, checkSection } from "./changelog.mjs";

const log = `# Changelog

## [Unreleased]

## [0.3.0] - 2026-12-10

### Added

- Third.

### Recorded data

No change to recorded data.

## [0.2.0] - 2026-12-01

### Fixed

- Second.

### Recorded data

Spectra are stored in kelvin.

## [0.1.0] - 2026-11-30

### Recorded data

First release.
`;

describe("changelogSection", () => {
  it("extracts the first section", () => {
    const s = changelogSection(log, "0.3.0");
    expect(s.startsWith("### Added")).toBe(true);
    expect(s).toContain("No change to recorded data.");
    expect(s).not.toContain("Second.");
  });

  it("extracts a middle section", () => {
    const s = changelogSection(log, "0.2.0");
    expect(s).toContain("Second.");
    expect(s).not.toContain("Third.");
    expect(s).not.toContain("First release.");
  });

  it("extracts the last section", () => {
    expect(changelogSection(log, "0.1.0")).toBe("### Recorded data\n\nFirst release.");
  });

  it("returns null for a missing version and does not match prefixes", () => {
    expect(changelogSection(log, "0.4.0")).toBeNull();
    expect(changelogSection(log, "0.3")).toBeNull();
  });

  it("handles CRLF line endings", () => {
    expect(changelogSection(log.replace(/\n/g, "\r\n"), "0.1.0")).toBe("### Recorded data\n\nFirst release.");
  });
});

describe("checkSection", () => {
  it("accepts a complete section", () => {
    expect(checkSection(changelogSection(log, "0.2.0"))).toEqual([]);
  });

  it("reports an empty section", () => {
    expect(checkSection("")).toEqual(["The section is empty."]);
    expect(checkSection(null)).toEqual(["The section is empty."]);
  });

  it("reports a missing Recorded data heading", () => {
    expect(checkSection("### Added\n\n- Something.")).toEqual(["The section has no \"### Recorded data\" subsection."]);
  });

  it("reports an empty Recorded data subsection", () => {
    const problems = checkSection("### Recorded data\n\n### Added\n\n- x");
    expect(problems).toEqual(["The \"### Recorded data\" subsection is empty."]);
  });
});
