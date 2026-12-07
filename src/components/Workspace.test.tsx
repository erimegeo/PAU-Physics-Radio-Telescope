import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InspectorSection } from "./InspectorSection";
import { Workspace } from "./Workspace";

describe("Workspace", () => {
  it("renders toolbar, plots and an expanded inspector toggle", () => {
    const html = renderToStaticMarkup(
      <Workspace toolbar={<span>TB</span>} inspector={<span>INSP</span>}>
        <span>PLOTS</span>
      </Workspace>,
    );
    expect(html).toContain("TB");
    expect(html).toContain("PLOTS");
    expect(html).toContain("INSP");
    expect(html).toMatch(/<button[^>]*aria-expanded="true"/);
  });
});

describe("InspectorSection", () => {
  it("is open by default and closed with defaultOpen=false", () => {
    const open = renderToStaticMarkup(<InspectorSection title="A">body-a</InspectorSection>);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("body-a");
    const closed = renderToStaticMarkup(
      <InspectorSection title="B" defaultOpen={false}>
        body-b
      </InspectorSection>,
    );
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("body-b");
  });
});
