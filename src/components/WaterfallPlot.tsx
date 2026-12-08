/**
 * Waterfall: frequency across, time down (row 0 at the top), colour = power. Rows are averaged to the
 * pixel height, never skipped; a pixel column over several channels shows their maximum. The
 * frequency window follows the spectrum plot, whose left and right margins this plot shares so the
 * axes line up. The image is built at canvas resolution and recomputed only when its inputs change.
 */

import { useEffect, useMemo, useRef } from "react";
import { binRowCounts, columnSpan, paintWaterfall, timeBin, visibleRange } from "../lib/waterfall";
import type { FrequencyAxis } from "../lib/plot";
import { useElementSize } from "./useElementSize";

/**
 * Redraw contract: the image is recomputed when the `rows` array identity, `rowCount`, `bins`, the
 * size, `axis` or `window` change. The live screen appends rows into a growing buffer and raises
 * `rowCount` with every append; a new recording gets a new array. Rows beyond `rowCount` are ignored.
 * Editing existing rows in place (or wrapping a ring buffer at constant `rowCount`) is not detected.
 */
type Props = {
  rows: Float32Array;
  rowCount: number;
  bins: number;
  axis: FrequencyAxis;
  /** Visible frequency window [Hz]; `null` shows the full band. */
  window: [number, number] | null;
  /** Flagged channel count of each row. */
  flagged?: Uint16Array;
  /** 1 where a row is part of a burst. */
  burst?: Uint8Array;
  /** Frequencies [Hz] drawn as dashed vertical lines (known interference). */
  lineMarkersHz?: number[];
  showFlags: boolean;
};

/** Same horizontal margins as `SpectrumPlot`. */
const LEFT = 60;
const RIGHT = 18;
/** Where the image sits in the element, for overlays drawn over it. */
export const WATERFALL_MARGINS = { left: LEFT, right: RIGHT };
const STRIP = 5;

export function WaterfallPlot({ rows, rowCount, bins, axis, window, flagged, burst, lineMarkersHz, showFlags }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { width, height } = useElementSize(wrapRef);
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  const plotWidth = Math.max(width - LEFT - RIGHT, 1);
  const pw = Math.max(1, Math.round(plotWidth * dpr));
  const ph = Math.max(1, Math.round(height * dpr));

  // Row averaging depends on the data and the height only, not on the zoom.
  const binned = useMemo(() => {
    const n = Math.min(rowCount, Math.floor(rows.length / Math.max(bins, 1)));
    const out = timeBin(rows, n, bins, ph);
    return { n, values: out, rows: n === 0 ? 0 : out.length / bins };
  }, [rows, rowCount, bins, ph]);

  // The colour scale comes from the bins in view, so it follows the zoom.
  const range = useMemo(() => visibleRange(binned.values, bins, binned.rows, columnSpan(axis, bins, window)), [binned, bins, axis, window]);

  const image = useMemo(() => {
    if (binned.rows === 0) return null;
    const data = new ImageData(pw, ph);
    const span = columnSpan(axis, bins, window);
    paintWaterfall(data.data, pw, ph, binned.values, bins, binned.rows, span, range[0], range[1]);
    return data;
  }, [binned, range, pw, ph, axis, bins, window]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    canvas.width = Math.round(width * dpr);
    canvas.height = ph;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const left = Math.round(LEFT * dpr);
    if (image) context.putImageData(image, left, 0);
    if (!showFlags || !image) return;

    const style = getComputedStyle(canvas);
    const stripW = Math.max(1, Math.round(STRIP * dpr));
    const strip = (values: Float32Array, color: string, x: number) => {
      const peak = Math.max(...values, 0);
      if (peak === 0) return;
      context.fillStyle = color;
      for (let py = 0; py < ph; py += 1) {
        const v = values[Math.min(values.length - 1, Math.floor((py * values.length) / ph))];
        if (v <= 0) continue;
        context.globalAlpha = 0.3 + 0.7 * (v / peak);
        context.fillRect(x, py, stripW, 1);
      }
      context.globalAlpha = 1;
    };
    // Flag strip on the right edge of the image, burst strip next to it.
    if (flagged) strip(binRowCounts(flagged.subarray(0, binned.n), ph, "mean"), style.getPropertyValue("--series-1") || "#e3a44a", left + pw - stripW);
    if (burst) strip(binRowCounts(burst.subarray(0, binned.n), ph, "any"), style.getPropertyValue("--warn") || "#f08a7e", left + pw - 2 * stripW - 1);

    if (lineMarkersHz?.length) {
      const [lowHz, highHz] = window ?? [axis.centerFrequencyHz - axis.sampleRateHz / 2, axis.centerFrequencyHz + axis.sampleRateHz / 2];
      context.strokeStyle = style.getPropertyValue("--muted") || "#9aa3ab";
      context.lineWidth = dpr;
      context.setLineDash([4 * dpr, 4 * dpr]);
      for (const hz of lineMarkersHz) {
        if (hz < lowHz || hz > highHz) continue;
        const px = left + ((hz - lowHz) / (highHz - lowHz)) * pw;
        context.beginPath();
        context.moveTo(px, 0);
        context.lineTo(px, ph);
        context.stroke();
      }
      context.setLineDash([]);
    }
  }, [image, binned, showFlags, flagged, burst, lineMarkersHz, window, axis, width, ph, pw, dpr]);

  return (
    <div className="waterfall" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Waterfall: frequency across, time downward, colour is power"
      />
    </div>
  );
}
