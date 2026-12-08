import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import point from "../../src-tauri/tests/fixtures/tangent-point.json";
import type { TangentPoint } from "./api";
import { EMPTY_CURVE, RotationCurve } from "./RotationCurve";

/** A synthetic recording of the pack's sky, and a real one. */
const OPEN = point as TangentPoint;
const OTHER: TangentPoint = { ...OPEN, id: "44444444-4444-4444-8444-444444444444", targetName: "l = 60°", source: "sdr", sky: null, lDeg: 60, vMaxKms: 29.5, rKpc: 7.36, vKms: 220 };
const SYNTHETIC_KEY = "Synthetic recording (simulated, not a measurement)";

function curve(overrides: Partial<Parameters<typeof RotationCurve>[0]> = {}) {
  return renderToStaticMarkup(
    <RotationCurve points={[OPEN, OTHER]} error={null} preset="iau" openId={OPEN.id} onOpen={() => undefined} onExport={() => undefined} exporting={false} {...overrides} />,
  );
}

describe("RotationCurve", () => {
  it("draws one point per observation, the open one larger and last, with the flat model of the constants", () => {
    const html = curve();
    expect(html.match(/class="curve-point"/g)).toHaveLength(1);
    expect(html.match(/class="curve-point synthetic open"/g)).toHaveLength(1);
    expect(html).toMatch(/<circle class="curve-point synthetic open"[^>]* r="6"/);
    expect(html.indexOf("curve-point synthetic open")).toBeGreaterThan(html.indexOf('class="curve-point"'));
    expect(html).toContain("Flat, V0 = 220 km/s (IAU)");
    // The published curve, from 3 to 8 kpc, only with the IAU constants it was derived with.
    expect(html).toContain("HI rotation curve, McClure-Griffiths &amp; Dickey 2016 (3–8 kpc)");
    // The plot's line and the legend's key.
    expect(html.match(/<line class="series literature"/g)).toHaveLength(2);
    const reid = curve({ preset: "reid" });
    expect(reid).not.toContain('<line class="series literature"');
    expect(reid).toContain("McClure-Griffiths &amp; Dickey 2016: drawn only with the IAU constants.");
    expect(html).toContain("R (kpc)");
    expect(html).toContain("V (km/s)");
    expect(html).toContain('class="series dashed"');
    // Each point names its observation, date, l and v_max for a screen reader and opens it from the keyboard.
    expect(html).toContain('aria-label="l = 60°, ');
    expect(html).toContain("l = 60.00°, v_t = 29.5 km/s, R = 7.36 kpc, V = 220.0 km/s. Open this observation.");
    expect(html).toContain("v_t = 110.0 km/s, R = 4.25 kpc, V = 220.0 km/s. Open now.");
    // The source is named, and a synthetic point is drawn hollow with its key in the legend.
    expect(html).toMatch(/aria-label="l = 30°, [^"]*, Synthetic · hi4pi-sky v1 sky: l = 30.00°/);
    expect(html).toMatch(/aria-label="l = 60°, [^"]*, SDR: l = 60.00°/);
    expect(html).toContain(SYNTHETIC_KEY);
    expect(curve({ points: [OTHER] })).not.toContain(SYNTHETIC_KEY);
    expect(html).not.toContain("no other model is drawn");
    expect(html.match(/role="button" tabindex="0"/g)).toHaveLength(2);
    expect(curve({ preset: "reid" })).toContain("Flat, V0 = 236 km/s (Reid et al. 2019)");
  });

  it("says why there is nothing to draw and keeps Export off then", () => {
    expect(curve({ points: [] })).toContain(EMPTY_CURVE);
    expect(curve({ points: null })).toContain("Reading the processed observations…");
    expect(curve({ points: null, error: "disk full" })).toContain("Could not read the rotation curve: disk full");
    for (const html of [curve({ points: [] }), curve({ points: null }), curve({ exporting: true })]) {
      expect(html).toMatch(/<button type="button" class="pane-toggle" disabled="">Export CSV<\/button>/);
    }
    expect(curve()).toMatch(/<button type="button" class="pane-toggle">Export CSV<\/button>/);
  });
});
