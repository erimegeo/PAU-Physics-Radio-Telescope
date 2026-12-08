import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HI_REST_HZ } from "../lib/observation";
import { velocityKms } from "../lib/velocity";
import { SpectrumPlot } from "./SpectrumPlot";

const AXIS = { centerFrequencyHz: HI_REST_HZ, sampleRateHz: 1e6, channels: 100 };
/** A band from the rest frequency up by a quarter of the span: negative velocities. */
const BAND = { lowHz: HI_REST_HZ, highHz: HI_REST_HZ + 250e3, label: "Line window" };

function plot(velocityRight: boolean, xLabel?: string) {
  return renderToStaticMarkup(
    <SpectrumPlot axis={AXIS} unit="kelvin" series={[{ label: "T_B", tone: "primary", values: new Array(100).fill(1) }]} description="Test" xAxis="velocity" bands={[BAND]} velocityRight={velocityRight} xLabel={xLabel} />,
  );
}

/** x of the horizontal axis's tick labels, in the order of their velocities. */
function tickXs(html: string): number[] {
  return [...html.matchAll(/<text class="tick" x="([\d.]+)" y="[\d.]+" text-anchor="middle">/g)].map((m) => Number(m[1]));
}

describe("SpectrumPlot on a velocity axis", () => {
  // The default width is 720 px: the plot spans x = 60 to 702.
  it("by default has frequency increasing to the right, so velocity decreases", () => {
    const html = plot(false);
    const xs = tickXs(html);
    expect(xs[0]).toBeGreaterThan(xs[xs.length - 1]);
    expect(html).toMatch(/<rect class="band" x="381" y="26" width="160.5"/);
    expect(html).toContain(">Velocity (km/s)</text>");
  });

  it("with velocityRight has velocity increasing to the right and takes the axis title", () => {
    const html = plot(true, "v_LSR (km/s)");
    const xs = tickXs(html);
    expect(xs[0]).toBeLessThan(xs[xs.length - 1]);
    // The band of negative velocities lies left of the centre.
    expect(html).toMatch(/<rect class="band" x="220.5" y="26" width="160.5"/);
    expect(html).toContain(">v_LSR (km/s)</text>");
    expect(velocityKms(BAND.highHz, HI_REST_HZ)).toBeLessThan(0);
  });
});
