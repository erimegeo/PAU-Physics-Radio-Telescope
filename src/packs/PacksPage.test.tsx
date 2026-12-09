import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { InstalledPack } from "./api";
import { PacksView } from "./PacksPage";
import { mergePacks, type ServerPack } from "./packs";
import type { Packs } from "./usePacks";

const ATTRIBUTION = "HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo, doi:10.5281/zenodo.5500447 (CC BY 4.0)";
const header = {
  name: "hi4pi-sky",
  version: 1,
  kind: "hi-cube",
  source: { license: "CC BY 4.0", attribution: ATTRIBUTION },
  grid: { dlDeg: 1, dbDeg: 1 },
  velocity: { v0Kms: -220.2, dvKms: 1.29, nv: 343 },
  resolution: { fwhmDeg: 2.5 },
} as never;
const installed = { name: "hi4pi-sky", version: 1, kind: "hi-cube", sizeBytes: 44_700_000, header } as unknown as InstalledPack;
const server = { name: "hi4pi-sky", version: 2, kind: "hi-cube", sizeBytes: 44_700_000, header, license: "CC BY 4.0", attribution: ATTRIBUTION } as unknown as ServerPack;

const fine = {
  ...server,
  name: "hi4pi-sky-fine",
  sizeBytes: 710_000_000,
  header: { ...(header as object), name: "hi4pi-sky-fine", grid: { dlDeg: 0.25, dbDeg: 0.25 }, resolution: { fwhmDeg: 0.5 } },
} as ServerPack;
const full = {
  ...server,
  name: "hi4pi-sky-full",
  sizeBytes: 2_850_000_000,
  header: { ...(header as object), name: "hi4pi-sky-full", grid: { dlDeg: 0.125, dbDeg: 0.125 }, resolution: { fwhmDeg: 0.27 } },
} as ServerPack;

function view(overrides: Partial<Packs>, diameterM: number | null = null) {
  const packs: Packs = {
    rows: mergePacks([installed], [server]),
    dataUpdate: true,
    canInstall: true,
    listed: true,
    recording: false,
    serverError: null,
    localError: null,
    busy: {},
    errors: {},
    importNote: null,
    importing: false,
    notes: {},
    install: async () => undefined,
    remove: async () => undefined,
    importFile: async () => undefined,
    cancel: async () => undefined,
    ...overrides,
  };
  return renderToStaticMarkup(<PacksView packs={packs} diameterM={diameterM} />);
}

describe("PacksView", () => {
  it("shows versions, resolution, license and the attribution text", () => {
    const html = view({});
    expect(html).toContain("Update available");
    expect(html).toContain("version 1");
    expect(html).toContain("version 2");
    expect(html).toContain("2.5° FWHM");
    expect(html).toContain("CC BY 4.0");
    expect(html).toContain("A&amp;A 594, A116");
    expect(html).toContain(">Update<");
  });
  it("renders an unknown kind without a header and offers no install", () => {
    const odd = { name: "x-cat", version: 1, kind: "catalog", sizeBytes: 5, header: {}, license: "MIT", attribution: "" } as unknown as ServerPack;
    const html = view({ rows: mergePacks([], [odd]) });
    expect(html).toContain("catalog");
    expect(html).toContain("cannot use this kind");
    expect(html).not.toContain(">Install<");
    expect(html).not.toContain("Resolution");
    expect(html).not.toContain("Suitable for");
  });
  it("offers Reinstall when the server differs, and a CC BY change note", () => {
    const html = view({ rows: mergePacks([installed], [{ ...server, version: 1, sha256: "other" } as ServerPack]) });
    expect(html).toContain("Differs from the server");
    expect(html).toContain(">Reinstall<");
    expect(html).toContain("Smoothed and resampled");
    expect(html).toContain("\u2212220.2");
    expect(html).not.toContain("Beam");
  });
  it("disables actions during a recording", () => {
    const html = view({ recording: true });
    expect(html).toContain("cannot change during a recording");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Update/);
  });
  it("shows progress and the install error", () => {
    const html = view({ busy: { "hi4pi-sky": "Downloading… 42 %" }, errors: { "hi4pi-sky": "Checksum mismatch." } });
    expect(html).toContain("Downloading… 42 %");
    expect(html).toContain("Checksum mismatch.");
  });
  it("offers Cancel once a download reports its percentage", () => {
    const cancel = /<button[^>]*>Cancel<\/button>/;
    expect(view({ busy: { "hi4pi-sky": "Downloading… 42 %" } })).toMatch(cancel);
    // Before the first percentage the app has not taken the download on yet.
    expect(view({ busy: { "hi4pi-sky": "Downloading…" } })).not.toMatch(cancel);
    expect(view({ busy: { "hi4pi-sky": "Installing…" } })).not.toMatch(cancel);
    expect(view({})).not.toMatch(cancel);
  });
  it("shows a cancelled download as a note, not as an error", () => {
    const html = view({ notes: { "hi4pi-sky": "Download cancelled." } });
    expect(html).toContain('<p class="banner" role="status">Download cancelled.</p>');
    expect(html).not.toContain('role="alert"');
  });
  it("disables the import while one runs", () => {
    expect(view({ importing: true })).toMatch(/<button[^>]*disabled[^>]*>Importing…<\/button>/);
    expect(view({})).toMatch(/<button type="button" class="btn">Import from file…<\/button>/);
  });
  it("disables actions outside the desktop app", () => {
    const html = view({ canInstall: false });
    expect(html).toContain("needs the desktop app");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Import from file…/);
    expect(html).not.toContain('type="file"');
  });
  it("says which dishes each HI cube serves and recommends one for the saved dish", () => {
    const html = view({}, 4);
    expect(html).toContain("Suitable for dishes up to 4.3 m");
    expect(html).toContain("Recommended for your 4 m dish");
    expect(html).not.toContain("is not installed");
    expect(html).not.toContain("fine enough");
    expect(view({})).not.toContain("Recommended");
  });
  it("gives the resolution of the finer packs exactly and the dish limit rounded down", () => {
    const html = view({ rows: mergePacks([installed], [server, fine, full]) });
    expect(html).toContain("2.5° FWHM, grid step 1° × 1°");
    expect(html).toContain("0.5° FWHM, grid step 0.25° × 0.25°");
    expect(html).toContain("0.27° FWHM, grid step 0.125° × 0.125°");
    // 36.99 m: a 37 m dish is not served.
    expect(html).toContain("Suitable for dishes up to 36.9 m");
  });
  it("says when the pack recommended for the dish is not installed", () => {
    const html = view({ rows: mergePacks([installed], [server, fine]) }, 10);
    expect(html).toContain("Suitable for dishes up to 19.1 m");
    expect(html).toMatch(/aria-label="hi4pi-sky-fine".*Recommended for your 10 m dish/);
    expect(html).not.toMatch(/aria-label="hi4pi-sky".*Recommended.*aria-label="hi4pi-sky-fine"/);
    expect(html).toContain("The pack recommended for your 10 m dish, hi4pi-sky-fine, is not installed.");
  });
  it("warns when no pack is fine enough for the dish", () => {
    const html = view({}, 50);
    expect(html).toContain("Recommended for your 50 m dish");
    expect(html).toContain("No pack is fine enough for your 50 m dish; hi4pi-sky comes closest.");
  });
  it("shows no server text when the server side is empty", () => {
    expect(view({ rows: [], dataUpdate: false })).not.toContain("Could not read");
  });
});
