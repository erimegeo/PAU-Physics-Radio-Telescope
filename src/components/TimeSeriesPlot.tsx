/**
 * Power against time. Long series are reduced to one min-max column per pixel, so a single high
 * spectrum stays visible; `markers` are times (s) drawn as vertical lines (bursts), at most one per pixel column.
 */

import { useId, useRef } from "react";
import { formatNumber } from "../lib/format";
import { decimateMinMax, linePath, niceTicks, paddedRange, tickDecimals } from "../lib/plot";
import { useElementSize } from "./useElementSize";

type Props = {
  times: Float32Array;
  series: { label: string; values: Float32Array; tone: "primary" | "context" | "accent" }[];
  markers?: number[];
  description?: string;
};

const MARGIN = { top: 12, right: 14, bottom: 30, left: 60 };

export function TimeSeriesPlot({ times, series, markers = [], description = "Power against time" }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const clipId = `ts-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { width, height } = useElementSize(wrapRef);
  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 40);
  const plotHeight = Math.max(height - MARGIN.top - MARGIN.bottom, 20);
  const bottom = MARGIN.top + plotHeight;

  const n = times.length;
  const columns = Math.max(1, Math.floor(plotWidth));
  const reduced = series.map((entry) => ({ entry, d: decimateMinMax(entry.values.subarray(0, n), columns) }));
  const [yLow, yHigh] = paddedRange(reduced.flatMap(({ d }) => [d.min, d.max]));
  const t0 = n > 0 ? times[0] : 0;
  const t1 = n > 0 ? times[n - 1] : 1;
  const span = t1 - t0 || 1;
  const x = (t: number) => MARGIN.left + ((t - t0) / span) * plotWidth;
  const y = (v: number) => MARGIN.top + (1 - (v - yLow) / (yHigh - yLow)) * plotHeight;
  const xTicks = niceTicks(t0, t1, Math.max(3, Math.floor(plotWidth / 80)));
  const yTicks = niceTicks(yLow, yHigh, Math.max(2, Math.floor(plotHeight / 40)));
  const xDigits = tickDecimals(xTicks);
  const yDigits = tickDecimals(yTicks);
  // One line per pixel column, so thousands of bursts never become thousands of nodes.
  const markerXs = [...new Set(markers.map((t) => Math.round(x(t))))];

  return (
    <div className="plot plot-fill" ref={wrapRef}>
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={description}>
        <clipPath id={clipId}>
          <rect x={MARGIN.left} y={MARGIN.top} width={plotWidth} height={plotHeight} />
        </clipPath>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line className="grid" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
            <text className="tick" x={MARGIN.left - 8} y={y(tick) + 4} textAnchor="end">
              {yDigits <= 4 ? formatNumber(tick, yDigits) : tick.toExponential(1)}
            </text>
          </g>
        ))}
        <line className="baseline" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={bottom} y2={bottom} />
        {xTicks.map((tick) => (
          <text key={tick} className="tick" x={x(tick)} y={bottom + 18} textAnchor="middle">
            {formatNumber(tick, xDigits)}
          </text>
        ))}
        <text className="axis-title" x={MARGIN.left + plotWidth} y={height - 2} textAnchor="end">
          Time (s)
        </text>
        <g clipPath={`url(#${clipId})`}>
          {reduced.map(({ entry, d }) => {
            const at = (k: number) => x((times[d.first[k]] + times[d.last[k]]) / 2);
            const dense = d.min.length < n;
            const upper = linePath(d.max, at, y);
            if (!dense) return <path key={entry.label} className={`series ${entry.tone}`} d={upper} />;
            // Envelope: along the maxima, back along the minima; the line on top keeps a lone spike visible.
            let area = "";
            for (let k = 0; k < d.max.length; k += 1) if (Number.isFinite(d.max[k])) area += `${area ? "L" : "M"}${at(k)},${y(d.max[k])}`;
            for (let k = d.min.length - 1; k >= 0; k -= 1) if (Number.isFinite(d.min[k])) area += `L${at(k)},${y(d.min[k])}`;
            return (
              <g key={entry.label}>
                <path className={`envelope ${entry.tone}`} d={`${area}Z`} />
                <path className={`series ${entry.tone}`} d={upper} />
              </g>
            );
          })}
          {/* Markers on top: a burst is also a spike in the series, which would otherwise hide its marker. */}
          {markerXs.map((px) => (
            <line key={px} className="burst-line" x1={px} x2={px} y1={MARGIN.top} y2={bottom} />
          ))}
        </g>
      </svg>
    </div>
  );
}
