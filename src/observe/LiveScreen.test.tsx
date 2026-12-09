import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SyntheticParams } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import type { Settings, StartInfo, Update } from "./api";
import { formatColumn, LiveInspector } from "./LiveInspector";
import { LiveToolbar } from "./LiveToolbar";
import { initialForm, skyChoice, skyNote } from "./liveForm";
import type { LiveRecording } from "./recorder";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "", dishDiameterM: 4, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "", sdr: "", gain: "" },
  deviceName: "",
};
const DEFAULTS: SyntheticParams = {
  centerFrequencyHz: 1_420_405_000,
  sampleRateHz: 2_400_000,
  channels: 2048,
  integrationS: 1,
  systemTemperatureK: 150,
  components: [],
  seed: 1,
};
const FORM = initialForm(SETTINGS, DEFAULTS);
const set = () => () => undefined;

const INFO = {
  id: "r1",
  startedAt: "2026-12-07T20:00:00Z",
  format: { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2048, integrationS: 1, unit: "kelvin" },
  source: "synthetic",
  setup: {} as StartInfo["setup"],
  timeScale: 1,
  plannedSpectra: 300,
  sizeLimitSpectra: 6400,
} satisfies StartInfo;
const LATEST: Update = {
  spectrumCount: 42,
  elapsedS: 42,
  bytesWritten: 42 * 8192,
  relativeNoise: 0.0012,
  last: [],
  mean: [],
  maxHold: [],
  rfi: { flaggedFraction: 0.004, bursts: 3, lastBurstS: 30, steadyLinesHz: [1_420_705_000] },
  rows: 42,
};
const RECORDING: LiveRecording = { info: INFO, latest: LATEST, restFrequencyHz: 1_420_405_751.768, savedSpectra: null };

function toolbar(overrides: Partial<Parameters<typeof LiveToolbar>[0]> = {}) {
  return renderToStaticMarkup(
    <LiveToolbar
      form={FORM}
      set={set}
      errors={{}}
      locked={false}
      shown={null}
      running={false}
      starting={false}
      stopping={false}
      components={2}
      sky={null}
      onStart={() => undefined}
      onStop={() => undefined}
      {...overrides}
    />,
  );
}

function inspector(overrides: Partial<Parameters<typeof LiveInspector>[0]> = {}) {
  return renderToStaticMarkup(
    <LiveInspector
      form={FORM}
      set={set}
      errors={{}}
      locked={false}
      reveal={0}
      shown={null}
      pointing={{ dish: null, target: null, error: null }}
      cursor={null}
      packs={[]}
      reference={{ kind: "off" }}
      onTrackReference={() => undefined}
      dish={SETTINGS.hardware}
      beamDeg={3.69}
      onOpenDish={() => undefined}
      {...overrides}
    />,
  );
}

const PACK = {
  name: "hi4pi-sky",
  version: 1,
  kind: "hi-cube",
  sha256: "ab".repeat(32),
  header: { source: { attribution: "HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo" } },
} as unknown as InstalledPack;

describe("sky model", () => {
  it("offers the installed HI cubes, with the dish's efficiency and no field of its own once one is chosen", () => {
    // An error on the field opens the collapsed "More settings" section.
    const open = { errors: { sky: "Check." } };
    const none = inspector(open);
    expect(none).toContain("Install the HI4PI pack on the Data packs page");
    expect(none).not.toContain("live-eta");
    const choice = skyChoice(PACK);
    const chosen = inspector({ ...open, packs: [PACK], form: { ...FORM, sky: choice } });
    expect(chosen).toContain("HI4PI sky (hi4pi-sky v1)");
    expect(chosen).toContain("Built-in components");
    expect(chosen).not.toContain("live-eta");
    expect(chosen).toContain("T_A = η_mb · T_B, with the dish&#x27;s main-beam efficiency from the Dish page");
    expect(chosen).toContain("<dt>Dish</dt><dd>4 m, beam 3.7°, η_mb 0.7</dd>");
    expect(chosen).not.toContain("Install the HI4PI pack");
  });

  it("notes when no installed pack is fine enough for the dish", () => {
    const pack = { ...PACK, sizeBytes: 1, header: { ...PACK.header, resolution: { fwhmDeg: 2.5 }, grid: { dlDeg: 1, dbDeg: 1 } } } as InstalledPack;
    const view = (dishDiameterM: number) =>
      inspector({ errors: { sky: "Check." }, packs: [pack], form: { ...FORM, sky: skyChoice(pack) }, dish: { ...SETTINGS.hardware, dishDiameterM } });
    const NOTE = "No installed sky pack is fine enough for a 10 m dish; the sky keeps the pack&#x27;s coarser resolution. See Data packs.";
    // hi4pi-sky serves dishes up to 4.3 m.
    expect(view(10)).toContain(NOTE);
    expect(view(4)).not.toContain("fine enough");
    // Only with a pack's sky.
    expect(inspector({ errors: { sky: "Check." }, packs: [pack], dish: { ...SETTINGS.hardware, dishDiameterM: 10 } })).not.toContain("fine enough");
  });

  it("says in the source note that the line comes from the pack", () => {
    expect(toolbar({ sky: skyNote(PACK, 0.6) })).toContain(
      "HI from the hi4pi-sky v1 data pack (HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&amp;A 594, A116), η_mb = 0.6",
    );
    expect(toolbar()).toContain("2 Gaussian HI components");
  });
});

describe("LiveToolbar", () => {
  it("offers Start and the synthetic speed before a recording", () => {
    const html = toolbar();
    expect(html).toContain(">Start<");
    expect(html).toContain('id="live-speed"');
    expect(html).not.toContain('id="live-gain"');
    expect(html).toContain("Not recording");
  });

  it("shows Stop, the status and the progress while recording, with the gain for the RTL-SDR", () => {
    const html = toolbar({ form: { ...FORM, source: "sdr" }, running: true, locked: true, shown: RECORDING });
    expect(html).toContain(">Stop<");
    expect(html).toContain('id="live-gain"');
    expect(html).toContain("0:42");
    expect(html).toContain("4:18 left");
    expect(html).toContain("σ 0.120 %");
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuemax="300"[^>]*aria-valuenow="42"/);
    expect(html).toMatch(/<select id="live-source" disabled=""/);
  });

  it("marks a field with an error", () => {
    expect(toolbar({ errors: { integration: "Enter a number." } })).toMatch(/tb-field invalid[^>]*title="Integration per spectrum: Enter a number."/);
  });
});

describe("LiveInspector", () => {
  it("keeps More settings closed", () => {
    const html = inspector();
    expect(html).toMatch(/aria-expanded="false"><span>More settings/);
    expect(html).not.toContain("live-dish-diameter");
  });

  it("opens More settings when one of its fields has an error", () => {
    const html = inspector({ errors: { latitude: "Latitude must be between −90 and 90 degrees." }, reveal: 1 });
    expect(html).toMatch(/aria-expanded="true"><span>More settings/);
    expect(html).toContain("Latitude must be between −90 and 90 degrees.");
  });

  it("summarises the interference of the shown recording", () => {
    const html = inspector({ shown: RECORDING });
    expect(html).toContain("0.40 %");
    expect(html).toContain("at 0:30");
    expect(html).toContain("1420.7050 MHz");
  });
});

describe("reference recording and the suggested reference", () => {
  const TRACKING = { ...FORM, mode: "tracking", targetLon: "30", targetLat: "0" };
  const SUGGESTION = { azDeg: 40, elDeg: 47, lDeg: 145.74, bDeg: 52.33, wKKms: 39.5, nHiCm2: 7.2e19 };

  it("offers the reference checkbox in the target section, ticked from the form", () => {
    expect(inspector()).toContain("Reference recording (off-source, for bandpass)");
    expect(inspector()).not.toMatch(/id="live-reference"[^>]*checked/);
    expect(inspector({ form: { ...FORM, reference: "on" } })).toMatch(/id="live-reference"[^>]*checked/);
  });

  it("shows az/el, l/b, W and N_HI of the suggestion with a button to track it", () => {
    const html = inspector({ form: TRACKING, reference: { kind: "ready", suggestion: SUGGESTION, pack: "hi4pi-sky" } });
    expect(html).toContain("Suggested reference");
    expect(html).toContain("az 40°, el 47.0°");
    expect(html).toContain("l 145.7°, b 52.3°");
    expect(html).toContain("39.5 K km/s");
    expect(html).toContain("7.20 × 10¹⁹ cm⁻²");
    expect(html).toContain(">Track this reference<");
    expect(inspector({ form: TRACKING, locked: true, reference: { kind: "ready", suggestion: SUGGESTION, pack: "hi4pi-sky" } })).toMatch(
      /<button[^>]*disabled=""[^>]*>Track this reference/,
    );
  });

  it("points to the Data packs page without a pack, and shows nothing when off", () => {
    expect(inspector({ form: TRACKING, reference: { kind: "noPack" } })).toContain("Data packs page");
    expect(inspector({ form: TRACKING, reference: { kind: "off" } })).not.toContain("Suggested reference");
    const message = inspector({ form: TRACKING, reference: { kind: "message", text: "Waiting for the target position." } });
    expect(message).toContain("Waiting for the target position.");
    expect(message).not.toContain("Track this reference");
  });

  it("formats column densities with a power of ten", () => {
    expect(formatColumn(1.823e20)).toBe("1.82 × 10²⁰ cm⁻²");
    expect(formatColumn(5e18)).toBe("5.00 × 10¹⁸ cm⁻²");
  });
});

describe("source label in the toolbar", () => {
  it("names the pack in the source choice and in the note", () => {
    const html = toolbar({ skyName: "hi4pi-sky" });
    expect(html).toContain(">Synthetic · hi4pi-sky sky</option>");
    expect(html).toContain("Source: Synthetic · hi4pi-sky sky.");
    expect(toolbar()).toContain(">Synthetic</option>");
  });
});
