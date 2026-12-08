import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HI_REST_HZ, type SyntheticParams } from "../lib/observation";
import type { PointingInfo, Settings } from "./api";
import { LiveInspector, type Cursor } from "./LiveInspector";
import { initialForm, type LiveForm } from "./liveForm";
import type { PointingState } from "./usePointing";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "", dishDiameterM: 4, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "", sdr: "", gain: "" },
  deviceName: "",
};
const DEFAULTS = {
  centerFrequencyHz: 1_420_405_000,
  sampleRateHz: 2_400_000,
  channels: 2048,
  integrationS: 1,
  systemTemperatureK: 150,
  components: [],
  seed: 1,
} satisfies SyntheticParams;
const FORM = initialForm(SETTINGS, DEFAULTS);
const TRACKING: LiveForm = { ...FORM, mode: "tracking", targetLon: "30", targetLat: "0" };

function info(overrides: Partial<PointingInfo> = {}): PointingInfo {
  return {
    lstDeg: 100,
    current: { azDeg: 180, elDeg: 50, lDeg: 30, bDeg: 0, raDeg: 280, decDeg: 0 },
    sunSeparationDeg: 90,
    belowHorizon: false,
    transit: { unixS: 1_796_600_000, elevationDeg: 49.6 },
    lsrCorrectionKms: 12.3,
    ...overrides,
  };
}

function render(form: LiveForm, pointing: PointingState, cursor: Cursor | null = null): string {
  return renderToStaticMarkup(
    <LiveInspector form={form} set={() => () => {}} errors={{}} locked={false} reveal={0} shown={null} pointing={pointing} cursor={cursor} packs={[]} reference={{ kind: "off" }} onTrackReference={() => {}} />,
  );
}

describe("LiveInspector", () => {
  const cursor: Cursor = { lowHz: HI_REST_HZ, highHz: HI_REST_HZ, full: false, restFrequencyHz: HI_REST_HZ, meanPower: 1, unit: "raw" };

  it("shows the LSR velocity next to the topocentric one, or a dash without a pointing", () => {
    const pointing = { dish: info(), target: null, error: null };
    const html = render(FORM, pointing, cursor);
    expect(html).toContain("<dt>Topocentric velocity</dt><dd>0.0 to 0.0 km/s</dd>");
    expect(html).toContain("<dt>LSR velocity</dt><dd>12.3 to 12.3 km/s</dd>");
    expect(render(FORM, { dish: null, target: null, error: null }, cursor)).toContain("<dt>LSR velocity</dt><dd>—</dd>");
  });

  it("gives the az/el to point at only while the tracked target is above the horizon", () => {
    const up = info();
    expect(render(TRACKING, { dish: up, target: up, error: null })).toContain("Point the dish at");
    const down = info({ belowHorizon: true, current: { ...up.current, elDeg: -30 } });
    const html = render(TRACKING, { dish: down, target: down, error: null });
    expect(html).not.toContain("Point the dish at");
    expect(html).toContain("Below the horizon now.");
    const never = info({ belowHorizon: true, transit: null });
    expect(render(TRACKING, { dish: never, target: never, error: null })).not.toContain("Point the dish at");
  });
});
