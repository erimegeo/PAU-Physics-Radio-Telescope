import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SyntheticParams } from "../lib/observation";
import type { Settings, StartInfo, Update } from "./api";
import { LiveInspector } from "./LiveInspector";
import { LiveToolbar } from "./LiveToolbar";
import { initialForm } from "./liveForm";
import type { LiveRecording } from "./recorder";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "", dishDiameterM: 4, feed: "", lna: "", sdr: "", gain: "" },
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
      {...overrides}
    />,
  );
}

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
  it("keeps More settings closed and has no reference flag yet", () => {
    const html = inspector();
    expect(html).toMatch(/aria-expanded="false"><span>More settings/);
    expect(html).not.toContain("live-dish-diameter");
    expect(html).not.toMatch(/reference/i);
  });

  it("opens More settings when one of its fields has an error", () => {
    const html = inspector({ errors: { dishDiameter: "Dish diameter must be between 0.3 and 100 meters." }, reveal: 1 });
    expect(html).toMatch(/aria-expanded="true"><span>More settings/);
    expect(html).toContain("Dish diameter must be between 0.3 and 100 meters.");
  });

  it("summarises the interference of the shown recording", () => {
    const html = inspector({ shown: RECORDING });
    expect(html).toContain("0.40 %");
    expect(html).toContain("at 0:30");
    expect(html).toContain("1420.7050 MHz");
  });
});
