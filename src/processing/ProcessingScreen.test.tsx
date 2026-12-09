import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { summaryFromMeta } from "../lib/observation";
import type { LibraryEntry } from "../library/merge";
import type { InstalledPack } from "../packs/api";
import { META, RUN } from "./fixtures";
import { initialForm, type ProcessingForm } from "./form";
import { DEFAULT_OVERLAYS, type Stage } from "./plotData";
import { ProcessingInspector } from "./ProcessingInspector";
import { emptyText } from "./ProcessingPage";
import { ProcessingPlots, type View } from "./ProcessingPlots";
import { ProcessingToolbar } from "./ProcessingToolbar";

const PACK = { name: "hi4pi-sky", version: 1, kind: "hi-cube", sha256: "ab".repeat(32), header: { source: { attribution: "HI4PI" } } } as unknown as InstalledPack;
const SKY_REF = { ...META, id: "sky-ref", targetName: "Reference", reference: true, startedAt: "2026-12-08T20:15:00Z" };
const OTHER_BAND = { ...META, id: "other", targetName: "FM test", format: { ...META.format, channels: 1024 } };

function entry(meta: typeof META, local: boolean): LibraryEntry {
  return {
    id: meta.id,
    location: local ? "local" : "cloud",
    summary: summaryFromMeta(meta),
    local: local ? { meta, sync: null, sizeBytes: 4800 } : null,
    remote: null,
    invalidation: null,
    differs: false,
    canUpload: local,
    canDownload: !local,
  };
}

function toolbar(overrides: Partial<Parameters<typeof ProcessingToolbar>[0]> = {}) {
  return renderToStaticMarkup(
    <ProcessingToolbar
      entries={[entry(META, true), entry({ ...META, id: "remote", targetName: "Cygnus", pointing: { ...META.pointing, mode: "tracking" } }, false)]}
      selectedId={META.id}
      onSelect={() => undefined}
      onDownload={null}
      downloading={false}
      stage="calibrated"
      onStage={() => undefined}
      view="spectrum"
      onView={() => undefined}
      onExport={() => undefined}
      exporting={false}
      running={false}
      processedAt={null}
      {...overrides}
    />,
  );
}

function plots(stage: Stage, overrides: Partial<Parameters<typeof ProcessingPlots>[0]> = {}, view: View = "spectrum") {
  return renderToStaticMarkup(
    <ProcessingPlots
      meta={META}
      placeholder="Choose an observation in the toolbar."
      run={RUN}
      stage={stage}
      view={view}
      overlays={DEFAULT_OVERLAYS}
      onOverlay={() => undefined}
      recording={{ data: null, error: null }}
      bands={{ on: [[100, 400]], ref: [] }}
      onBands={() => undefined}
      canAddReference={false}
      referenceRoom
      messages={null}
      curve={null}
      {...overrides}
    />,
  );
}

function inspector(form: Partial<ProcessingForm> = {}, overrides: Partial<Parameters<typeof ProcessingInspector>[0]> = {}) {
  return renderToStaticMarkup(
    <ProcessingInspector
      form={{ ...initialForm(600, "hi4pi-sky"), ...form }}
      update={() => undefined}
      errors={{}}
      meta={META}
      locals={[META, SKY_REF, OTHER_BAND]}
      packs={[PACK]}
      run={RUN}
      runError={null}
      suggestion={{ kind: "idle" }}
      onSuggest={() => undefined}
      referenceRoom
      {...overrides}
    />,
  );
}

describe("toolbar", () => {
  it("lists local observations and those on the server, with target, date, duration and mode", () => {
    const html = toolbar();
    expect(html).toContain('<optgroup label="On this computer">');
    expect(html).toContain('<optgroup label="On the server (download to process)">');
    expect(html).toMatch(/l = 30° · \d+ Dec 2026, \d\d:00 · 10 min · drift/);
    expect(html).toMatch(/Cygnus · .* · 10 min · tracking/);
    expect(html).not.toContain(">Download<");
  });

  it("offers the download for a server-only observation, and the stage and view switches", () => {
    const html = toolbar({ selectedId: "remote", onDownload: () => undefined, onExport: null });
    expect(html).toContain(">Download<");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Export CSV/);
    for (const label of ["Raw", "Flagged", "Bandpass", "Calibrated", "Spectrum", "Waterfall"]) expect(html).toContain(`>${label}</button>`);
    expect(html).toContain('aria-pressed="true">Calibrated');
    expect(html).not.toContain("3D");
  });

  it("says when it is processing, and when the list is empty", () => {
    expect(toolbar({ running: true })).toContain("Processing…");
    expect(toolbar({ processedAt: "2026-12-08T12:00:00Z" })).toMatch(/Processed \d\d:00</);
    expect(toolbar({ entries: [] })).toContain("No observations yet");
    expect(toolbar({ entries: null })).toContain("Loading the observations…");
  });
});

describe("main pane by stage", () => {
  it("Raw: the ON and reference means against frequency", () => {
    const html = plots("raw");
    expect(html).toContain('id="processing-main-title">Raw</h2>');
    expect(html).toContain("ON mean</span>");
    expect(html).toContain("Reference mean (flagged channels removed)</span>");
    expect(html).toContain("Frequency (MHz)");
  });

  it("Flagged: the flagged fraction in the legend", () => {
    expect(plots("flagged")).toContain("ON mean, flagged removed (12.50 % flagged)");
  });

  it("Bandpass: the ratio and its baseline against velocity, with the line window", () => {
    const html = plots("bandpass");
    expect(html).toContain("Ratio P_on / P_ref");
    expect(html).toContain("Baseline fit</span>");
    expect(html).toContain(">v_LSR (km/s)</text>");
    expect(html).toContain('class="band"');
  });

  it("Calibrated: T_B, the overlay toggles and the v_t and threshold markers, named in the legend", () => {
    const html = plots("calibrated");
    expect(html).toContain("Brightness temperature T_B (K)");
    expect(html).toMatch(/aria-pressed="true">.*Reference \(pack T_B\)/);
    expect(html).toMatch(/aria-pressed="false">.*Residual/);
    expect(html).toMatch(/aria-pressed="true">.*T_B smoothed over 2.5 km\/s/);
    expect(html).toContain("v_LSR (km/s)");
    expect(html).toContain("v_t 110.0 km/s");
    expect(html).toContain('<line class="marker quiet"');
    expect(html).toContain("threshold 128.5 km/s");
    expect(html).toMatch(/<span class="pane-key"><svg[^>]*><line class="marker"[^>]*><\/line><\/svg>Terminal velocity v_t \(edge fit\)<\/span>/);
    expect(html).toMatch(/<span class="pane-key"><svg[^>]*><line class="marker quiet"[^>]*><\/line><\/svg>Threshold crossing \(for comparison\)<\/span>/);
    expect(html).toContain('<path class="series fine"');
    // The residual is off by default: its toggle is there, its line is not.
    expect(html).not.toContain('<path class="series context"');
  });

  it("places the rotation curve pane it is given and edits the ranges below", () => {
    const html = plots("calibrated", { curve: <section id="curve-pane" /> });
    expect(html).toContain('<section id="curve-pane"></section>');
    expect(html).toContain(">Add ON<");
    expect(html).not.toContain(">Add reference<");
    expect(plots("calibrated", { canAddReference: true })).toContain(">Add reference<");
    // With the ON range over the whole recording the button is disabled and says why.
    const full = plots("calibrated", { canAddReference: true, referenceRoom: false });
    expect(full).toMatch(/disabled="" aria-describedby="processing-range-hint">Add reference</);
    expect(full).toContain('id="processing-range-hint">Shorten the ON range first to make room for a reference range.</p>');
    expect(html).toContain("Reading the spectra…");
  });

  it("shows the waterfall with the ON and reference bands", () => {
    // Node has no ImageData; the waterfall's picture is not under test here.
    globalThis.ImageData ??= class {
      data: Uint8ClampedArray;
      constructor(
        public width: number,
        public height: number,
      ) {
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    } as unknown as typeof ImageData;
    const recording = { data: { id: META.id, rows: new Float32Array(600 * 2), count: 600, flagged: undefined }, error: null };
    const html = plots("calibrated", { recording, bands: { on: [[100, 400]], ref: [[450, 600]] } }, "waterfall");
    expect(html).toContain('id="processing-waterfall-title">Waterfall</h2>');
    expect(html).toContain('class="range-band on"');
    expect(html).toContain('class="range-band ref"');
    // Elapsed time at the edges (600 spectra of 1 s) and the band's edge frequencies.
    expect(html).toContain('<span class="range-time start" style="width:54px">0:00</span>');
    expect(html).toContain('<span class="range-time end" style="width:54px">10:00</span>');
    expect(html).toMatch(/<div class="range-axis"[^>]*><span>1419\.205<\/span><span>Frequency \(MHz\)<\/span><span>1421\.605<\/span><\/div>/);
    expect(html).toContain('title="ON range: spectra 100 to 400 (1:40 to 6:40)"');
    // The main waterfall is read-only; the one below can be edited.
    expect(html.match(/role="button"/g)).toHaveLength(2);
    expect(html).toContain("Arrow keys move it, Delete removes it.");
  });
});

describe("empty and error states", () => {
  it("prompts for what is missing before there is a result", () => {
    const base = { loading: false, none: false, selected: true, remoteOnly: false, open: true, needsReference: false, running: false, failed: false };
    expect(emptyText({ ...base, none: true })).toBe("No observations yet. Record one on the Live observation page, or download one from the Dashboard.");
    expect(emptyText({ ...base, selected: false })).toBe("Choose an observation in the toolbar.");
    expect(emptyText({ ...base, remoteOnly: true })).toBe("This observation is on the server. Download it to process it.");
    expect(emptyText({ ...base, needsReference: true })).toBe("Choose a reference in the panel on the right to process this observation.");
    expect(emptyText({ ...base, failed: true })).toBe("Processing failed; the message is in the panel on the right.");
    const html = plots("calibrated", { run: null, placeholder: "Choose a reference in the panel on the right to process this observation." });
    expect(html).toContain("Choose a reference in the panel on the right to process this observation.");
  });

  it("puts a pipeline error next to its step, or at the top, and keeps the results", () => {
    const atStep = inspector({}, { runError: { message: "The mask window must be an odd number of spectra.", step: "flagging" } });
    expect(atStep).toMatch(/<span>Flagging<\/span>.*The mask window must be an odd number of spectra\./s);
    // The collapsed Flagging section opens for its error.
    expect(atStep).toMatch(/aria-expanded="true"><span>Flagging/);
    expect(atStep).toContain("Terminal velocity v_t</dt><dd>110.0 km/s");
    const atTop = inspector({}, { runError: { message: "Processing stopped unexpectedly.", step: null } });
    expect(atTop).toMatch(/^<p class="banner error inspector-banner" role="alert">Processing stopped unexpectedly\./);
  });
});

describe("inspector", () => {
  it("has the steps in order, Flagging closed until needed", () => {
    const html = inspector();
    const order = ["Target and reference", "Flagging", "Calibration", "Sky model", "Baseline", "Tangent point", "Results"].map((title) =>
      html.indexOf(`<span>${title}</span>`),
    );
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
    expect(html).toMatch(/aria-expanded="false"><span>Flagging/);
  });

  it("names the source with the shared label", () => {
    expect(inspector({}, { meta: { ...META, synthetic: { sky: { name: "hi4pi-sky" } } } as unknown as typeof META })).toContain(
      "<dt>Source</dt><dd>Synthetic · hi4pi-sky sky</dd>",
    );
  });

  it("offers T_sys on the load only where the calibration uses it, and says where a manual T_sys applies", () => {
    const field = (calibration: ProcessingForm["calibration"]) => inspector({ referenceKind: "load", referenceId: "sky-ref", calibration, loadTSys: "370" });
    expect(field("manual")).toMatch(/<input id="processing-load-tsys"[^>]*value="370"\/>/);
    expect(field("manual")).not.toMatch(/<input id="processing-load-tsys"[^>]*disabled/);
    expect(field("fit")).toMatch(/<input id="processing-load-tsys"[^>]*disabled=""/);
    expect(field("fit")).toContain("Not used: the fit finds the scale.");
    expect(field("manual")).not.toContain("Not used: the fit finds the scale.");
    const html = inspector();
    expect(html).toContain("Manual: a system temperature known from elsewhere. With a sky or same-recording reference it is the one at the reference position");
    expect(html).not.toContain("at the ON position.");
  });

  it("asks for a reference and lists the recordings that can serve, nearest and flagged first", () => {
    expect(inspector()).toContain("Choose a reference to process this observation.");
    const html = inspector({ referenceKind: "sky", referenceId: "sky-ref" });
    expect(html).toMatch(/<option value="sky-ref" selected="">Reference · .* · reference<\/option>/);
    expect(html).toMatch(/<option value="other" disabled="">FM test · .*1024 channels, not 2\.<\/option>/);
    expect(html).toContain("From–to of its 600 spectra");
  });

  it("offers the target (l, b) for a drift recording and the data pack's suggestion for a same-recording reference", () => {
    const html = inspector({ referenceKind: "same" });
    expect(html).toContain('id="processing-target-l"');
    expect(html).toContain("Add a reference range on the waterfall (Add reference), or suggest one from the data pack.");
    expect(html).toContain(">Suggest from the data pack<");
    expect(inspector({ referenceKind: "same" }, { referenceRoom: false })).toContain("Shorten the ON range first to make room for a reference range.");
    const tracking = renderToStaticMarkup(
      <ProcessingInspector
        form={{ ...initialForm(600, ""), referenceKind: "same" }}
        update={() => undefined}
        errors={{}}
        meta={{ ...META, pointing: { ...META.pointing, mode: "tracking" } }}
        locals={[META]}
        packs={[]}
        run={null}
        runError={null}
        suggestion={{ kind: "idle" }}
        onSuggest={() => undefined}
        referenceRoom
      />,
    );
    expect(tracking).not.toContain('id="processing-target-l"');
    expect(tracking).toContain("Add a reference range on the waterfall (Add reference).");
    expect(tracking).not.toContain("Suggest from the data pack");
    expect(tracking).toContain("Shown once the observation is processed.");
  });

  it("disables fitting and the automatic line window without a pack, and marks η as an assumed value", () => {
    const html = inspector({ pack: "", calibration: "manual", lineWindow: "manual" });
    expect(html).toContain('<option value="fit" disabled="">Fit to the sky model</option>');
    expect(html).toContain('<option value="auto" disabled="">From the sky model</option>');
    expect(html).toContain("Fitting needs a data pack chosen in Sky model.");
    expect(html).toContain('<span class="tag">U</span> Starts from the dish setting recorded with the observation (0.7 before 0.5.0), an assumed value');
    expect(inspector({ pack: "" }, { packs: [] })).toContain("install one on the Data packs page");
  });

  it("shows the beam, the constants and the smoothing width with its explanation", () => {
    const html = inspector();
    expect(html).toContain("Beam FWHM (dish)</dt><dd>3.75°");
    expect(html).toContain("IAU: 8.5 kpc, 220 km/s (Kerr and Lynden-Bell 1986)");
    expect(html).toContain("Reid et al. 2019: 8.15 kpc, 236 km/s");
    expect(html).toContain('id="processing-smoothing"');
    expect(html).toContain(
      "The threshold crossing is found on the profile smoothed to this width; on raw 0.25 km/s channels noise on the shallow line wing pushes it outward.",
    );
    expect(html).not.toMatch(/ruling|\bR1\d\b|\bR2\d\b/);
  });

  it("lists the results, the warnings and why there is no tangent", () => {
    const html = inspector();
    expect(html).toContain("Expected rms (radiometer, T_B)</dt><dd>0.48 K");
    // v_t and the threshold crossing each explain themselves and name the source.
    expect(html).toMatch(/Terminal velocity v_t<\/dt><dd>110.0 km\/s<button[^>]*aria-label="About the terminal velocity"/);
    expect(html).toMatch(/Threshold crossing \(for comparison\)<\/dt><dd>128.5 km\/s at 1.00 K<button[^>]*aria-label="About the threshold crossing"/);
    expect(html).toContain("6.3, 12.3 and 25.9 km/s");
    expect(html).toContain("about 20 km/s on the HI4PI sky");
    expect(html.match(/McClure-Griffiths and Dickey 2007, ApJ 671, 427/g)).toHaveLength(2);
    expect(html).toContain("The data pack is coarser than the beam; the model uses the pack&#x27;s resolution.");
    const note = "No tangent velocity: it is defined only for 0° < l < 90°, and the mean l is 120.00°.";
    const result = { ...RUN.response.result, tangent: null, tangentNote: note };
    expect(inspector({}, { run: { ...RUN, response: { ...RUN.response, result } } })).toContain("No tangent velocity: it is defined only for 0° &lt; l &lt; 90°");
  });
});
