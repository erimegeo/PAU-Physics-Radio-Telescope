import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TimeSeriesPlot } from "./TimeSeriesPlot";

describe("TimeSeriesPlot", () => {
  it("draws at most one burst marker per pixel column", () => {
    const times = Float32Array.from({ length: 6000 }, (_, i) => i * 0.1);
    const series = [{ label: "Whole band", values: Float32Array.from(times, (t) => Math.sin(t)), tone: "primary" as const }];
    const markers = Array.from({ length: 3000 }, (_, i) => i * 0.2);
    // Before the element is measured the plot is 720 px wide: 646 px between the margins.
    const lines = renderToStaticMarkup(<TimeSeriesPlot times={times} series={series} markers={markers} />).match(/burst-line/g) ?? [];
    expect(lines.length).toBeGreaterThan(600);
    expect(lines.length).toBeLessThanOrEqual(647);
  });
});
