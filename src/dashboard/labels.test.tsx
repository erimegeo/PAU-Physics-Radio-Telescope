import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ObservationDetail } from "../components/ObservationDetail";
import { summaryFromMeta } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import type { LibraryEntry } from "../library/merge";
import type { InstalledPack } from "../packs/api";
import { EntryChips } from "./ObservationList";

const SKY = { name: "hi4pi-sky", version: 1, sha256: "0123456789abcdef".repeat(4), eta: 0.7 };
const withSky = sampleMeta({ synthetic: { ...sampleMeta().synthetic!, sky: SKY } });
const PACK = { name: "hi4pi-sky", sha256: SKY.sha256, header: { source: { attribution: "HI4PI Collaboration, 2016" } } } as unknown as InstalledPack;

function detail(meta = withSky, skyPack: InstalledPack | null = null) {
  return renderToStaticMarkup(<ObservationDetail summary={summaryFromMeta(meta)} spectra={{ status: "idle" }} skyPack={skyPack} />);
}

describe("observation detail", () => {
  it("labels a pack-sky recording and shows the pack, its digest and η", () => {
    const html = detail();
    expect(html).toContain("Synthetic · hi4pi-sky sky (not a real measurement)");
    expect(html).toContain("hi4pi-sky v1, SHA-256 <code>0123456789ab</code>, η = 0.70");
    expect(html).not.toContain("Sky attribution");
  });

  it("adds the attribution of the installed pack, only for the same file", () => {
    expect(detail(withSky, PACK)).toContain("<dt>Sky attribution</dt><dd>HI4PI Collaboration, 2016</dd>");
    expect(detail(withSky, { ...PACK, sha256: "f".repeat(64) })).not.toContain("Sky attribution");
  });

  it("keeps plain synthetic recordings as Synthetic", () => {
    const html = detail(sampleMeta());
    expect(html).toContain("Synthetic (not a real measurement)");
    expect(html).not.toContain("Sky model");
  });
});

describe("EntryChips", () => {
  const entry = (reference: boolean | undefined): LibraryEntry =>
    ({
      summary: summaryFromMeta(sampleMeta()),
      invalidation: null,
      differs: false,
      local: { meta: sampleMeta({ reference }) },
      remote: null,
    }) as unknown as LibraryEntry;

  it("marks reference recordings", () => {
    expect(renderToStaticMarkup(<EntryChips entry={entry(true)} />)).toContain(">Reference<");
    expect(renderToStaticMarkup(<EntryChips entry={entry(false)} />)).toBe("");
    expect(renderToStaticMarkup(<EntryChips entry={entry(undefined)} />)).toBe("");
  });
});
