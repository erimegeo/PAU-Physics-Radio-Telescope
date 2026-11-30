import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseNotes, recordedDataChange, ReleaseNotes } from "./notes";

const BODY = `### Added

- Update dialog with **release notes**
- Sidebar entry
  - nested \`code\` item

### Fixed

Plain paragraph
continues here.

### Recorded data

Spectra now store the \`lst\` column.

## Other
text`;

describe("parseNotes", () => {
  it("parses headings, lists with nesting, and paragraphs", () => {
    const blocks = parseNotes(BODY);
    expect(blocks.map((b) => b.type)).toEqual([
      "heading", "list", "heading", "paragraph", "heading", "paragraph", "heading", "paragraph",
    ]);
    const list = blocks[1];
    if (list.type !== "list") throw new Error("expected list");
    expect(list.items).toHaveLength(2);
    expect(list.items[1].children).toHaveLength(1);
    const para = blocks[3];
    if (para.type !== "paragraph") throw new Error("expected paragraph");
    expect(para.inline).toEqual([{ kind: "text", text: "Plain paragraph continues here." }]);
  });
});

describe("recordedDataChange", () => {
  it("returns the section content", () => {
    expect(recordedDataChange(BODY)).toBe("Spectra now store the `lst` column.");
  });

  it("returns null for the no-change sentence in any case, with or without the period", () => {
    expect(recordedDataChange("### Recorded data\n\nNo change to recorded data.\n")).toBeNull();
    expect(recordedDataChange("### Recorded data\nno change to recorded data")).toBeNull();
  });

  it("returns null for the no-change sentence written as a bullet", () => {
    expect(recordedDataChange("### Recorded data\n\n- No change to recorded data.\n")).toBeNull();
    expect(recordedDataChange("### Recorded data\n* no change to recorded data")).toBeNull();
    expect(recordedDataChange("### Recorded data\n- Spectra gain a column.")).toBe("- Spectra gain a column.");
  });

  it("returns null when the section is absent or empty", () => {
    expect(recordedDataChange("### Added\n- x")).toBeNull();
    expect(recordedDataChange("### Recorded data\n\n### Fixed\n- y")).toBeNull();
  });

  it("stops at the next level 2 or 3 heading", () => {
    expect(recordedDataChange("### Recorded data\nA\n\n### Fixed\nB")).toBe("A");
  });
});

describe("ReleaseNotes", () => {
  it("renders bold, code, lists and small headings as elements", () => {
    const html = renderToStaticMarkup(<ReleaseNotes body={BODY} />);
    expect(html).toContain("<strong>release notes</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<ul");
    expect(html).toContain("Recorded data");
  });

  it("does not pass HTML through", () => {
    const html = renderToStaticMarkup(<ReleaseNotes body={'<script>alert(1)</script>\n\n- <b>x</b>'} />);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows https link targets in the title only and never makes anchors", () => {
    const html = renderToStaticMarkup(
      <ReleaseNotes body="See [docs](https://example.com/a) and [bad](javascript:alert(1))." />,
    );
    expect(html).toContain('title="https://example.com/a"');
    expect(html).toContain("docs");
    expect(html).not.toContain("<a");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("bad");
  });

  it("leaves unsupported syntax literal", () => {
    const html = renderToStaticMarkup(<ReleaseNotes body={"1. one\n\n#### four\n\n_it_ ~~s~~"} />);
    expect(html).toContain("1. one");
    expect(html).toContain("#### four");
    expect(html).toContain("_it_ ~~s~~");
  });
});
