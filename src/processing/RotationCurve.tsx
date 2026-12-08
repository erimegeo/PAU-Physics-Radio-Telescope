/**
 * Rotation curve pane of the processing screen: V against R, one point per local observation whose
 * processing found a tangent velocity, the open one drawn larger, the flat model at V0 of the constants the
 * points were computed with and, with the IAU constants, the published HI rotation curve. A synthetic
 * recording's point is hollow. Pointing at or focusing a point names its observation; clicking it, or Enter,
 * opens it.
 */

import { useRef, useState, type KeyboardEvent } from "react";
import { HelpTip } from "../components/HelpTip";
import { displayName } from "../components/ObservationDetail";
import { Key } from "../components/PaneToggle";
import { useElementSize } from "../components/useElementSize";
import { formatDateTime, formatNumber } from "../lib/format";
import { niceTicks, paddedRange, tickDecimals } from "../lib/plot";
import type { TangentPoint } from "./api";
import { CONSTANTS, type ConstantsPreset } from "./form";
import { degrees, kms } from "./results";
import { sourceName } from "./csv";
import { LITERATURE_LABEL, literatureCurve, modelLabel } from "./curve";

export const EMPTY_CURVE = "The rotation curve appears here once observations have a tangent result.";

const MARGIN = { top: 22, right: 16, bottom: 34, left: 52 };

type Props = {
  /** `null` while they are read. */
  points: TangentPoint[] | null;
  error: string | null;
  /** The constants `points` were computed with. */
  preset: ConstantsPreset;
  /** The observation open in the screen. */
  openId: string;
  onOpen: (id: string) => void;
  onExport: () => void;
  exporting: boolean;
};

const SYNTHETIC_KEY = "Synthetic recording (simulated, not a measurement)";

function describe(point: TangentPoint): string {
  return `${displayName(point)}, ${formatDateTime(point.startedAt)}, ${sourceName(point.source, point.sky)}: l = ${degrees(point.lDeg)}, v_t = ${kms(point.vMaxKms)}, R = ${formatNumber(point.rKpc, 2)} kpc, V = ${kms(point.vKms)}`;
}

function CurvePlot({ points, preset, openId, onOpen }: Pick<Props, "preset" | "openId" | "onOpen"> & { points: TangentPoint[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, height } = useElementSize(wrapRef);
  const legendRef = useRef<HTMLSpanElement>(null);
  // The plot starts below the models' keys, which take more lines in a narrow pane.
  const top = Math.max(MARGIN.top, useElementSize(legendRef, { width: 0, height: 0 }).height + 6);
  const [shownId, setShownId] = useState<string | null>(null);
  const { r0Kpc, v0Kms } = CONSTANTS[preset];
  const literature = literatureCurve(preset);
  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 40);
  const plotHeight = Math.max(height - top - MARGIN.bottom, 20);
  const bottom = top + plotHeight;
  // Tangent points lie inside the solar circle, R = R0 sin l < R0.
  const xHigh = r0Kpc * 1.05;
  const [yLow, yHigh] = paddedRange([[...points.map((p) => p.vKms), v0Kms, ...(literature ?? []).map(([, v]) => v)]]);
  const x = (r: number) => MARGIN.left + (r / xHigh) * plotWidth;
  const y = (v: number) => top + (1 - (v - yLow) / (yHigh - yLow)) * plotHeight;
  const xTicks = niceTicks(0, xHigh, Math.max(3, Math.floor(plotWidth / 70)));
  const yTicks = niceTicks(yLow, yHigh, Math.max(2, Math.floor(plotHeight / 36)));
  const [xDigits, yDigits] = [tickDecimals(xTicks), tickDecimals(yTicks)];
  // The open observation last, so it is drawn on top.
  const ordered = [...points.filter((p) => p.id !== openId), ...points.filter((p) => p.id === openId)];
  const shown = points.find((p) => p.id === shownId) ?? null;
  const open = (id: string) => (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen(id);
  };

  return (
    <div className="plot plot-fill" ref={wrapRef}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="group"
        aria-label={`Rotation curve: V against R for ${points.length} ${points.length === 1 ? "observation" : "observations"}, with the model ${modelLabel(preset)}.`}
      >
        <text className="axis-title" x={MARGIN.left} y={14}>
          V (km/s)
        </text>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line className="grid" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
            <text className="tick" x={MARGIN.left - 8} y={y(tick) + 4} textAnchor="end">
              {formatNumber(tick, yDigits)}
            </text>
          </g>
        ))}
        <line className="baseline" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={bottom} y2={bottom} />
        {xTicks.map((tick) => (
          <g key={tick}>
            <line className="baseline" x1={x(tick)} x2={x(tick)} y1={bottom} y2={bottom + 5} />
            <text className="tick" x={x(tick)} y={bottom + 18} textAnchor="middle">
              {formatNumber(tick, xDigits)}
            </text>
          </g>
        ))}
        <text className="axis-title" x={MARGIN.left + plotWidth} y={height - 4} textAnchor="end">
          R (kpc)
        </text>
        <line className="series dashed" x1={x(0)} x2={x(r0Kpc)} y1={y(v0Kms)} y2={y(v0Kms)} />
        {literature && <line className="series literature" x1={x(literature[0][0])} x2={x(literature[1][0])} y1={y(literature[0][1])} y2={y(literature[1][1])} />}
        {ordered.map((point) => (
          <circle
            key={point.id}
            className={`curve-point${point.source === "synthetic" ? " synthetic" : ""}${point.id === openId ? " open" : ""}`}
            cx={x(point.rKpc)}
            cy={y(point.vKms)}
            r={point.id === openId ? 6 : 4}
            role="button"
            tabIndex={0}
            aria-label={`${describe(point)}.${point.id === openId ? " Open now." : " Open this observation."}`}
            onPointerEnter={() => setShownId(point.id)}
            onPointerLeave={() => setShownId((id) => (id === point.id ? null : id))}
            // From the keyboard only: a click opens the observation, and a lasting box would hide its neighbours.
            onFocus={(event) => event.currentTarget.matches(":focus-visible") && setShownId(point.id)}
            onBlur={() => setShownId((id) => (id === point.id ? null : id))}
            onClick={() => onOpen(point.id)}
            onKeyDown={open(point.id)}
          />
        ))}
      </svg>
      {/* In the top margin, beside the axis title: the head is too narrow for it and the plot holds the points. */}
      <span className="curve-legend" ref={legendRef}>
        <Key tone="dashed">{modelLabel(preset)}</Key>
        {literature ? <Key tone="literature">{LITERATURE_LABEL}</Key> : <span>McClure-Griffiths & Dickey 2016: drawn only with the IAU constants.</span>}
        {points.some((p) => p.source === "synthetic") && (
          <span className="pane-key">
            <svg className="key" viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
              <circle className="curve-point synthetic" cx="7" cy="4" r="3" />
            </svg>
            {SYNTHETIC_KEY}
          </span>
        )}
      </span>
      {shown && (
        <div
          className="plot-tooltip"
          // Beside the point, on the side with more room.
          style={{
            ...(x(shown.rKpc) > MARGIN.left + plotWidth * 0.6 ? { right: width - x(shown.rKpc) + 12 } : { left: x(shown.rKpc) + 12 }),
            ...(y(shown.vKms) < top + plotHeight / 2 ? { top: y(shown.vKms) - 8 } : { bottom: height - y(shown.vKms) - 8 }),
          }}
        >
          <p className="tooltip-x">{displayName(shown)}</p>
          <p className="tooltip-sub">{formatDateTime(shown.startedAt)}</p>
          <p className="tooltip-sub">{sourceName(shown.source, shown.sky)}</p>
          <p className="tooltip-row">
            <strong>{degrees(shown.lDeg)}</strong>
            <span>l</span>
          </p>
          <p className="tooltip-row">
            <strong>{kms(shown.vMaxKms)}</strong>
            <span>v_t</span>
          </p>
        </div>
      )}
    </div>
  );
}

export function RotationCurve({ points, error, preset, openId, onOpen, onExport, exporting }: Props) {
  const empty = error
    ? `Could not read the rotation curve: ${error}`
    : points === null
      ? "Reading the processed observations…"
      : points.length === 0
        ? EMPTY_CURVE
        : null;
  return (
    <section className="live-pane processing-curve" aria-labelledby="processing-curve-title">
      <div className="pane-head">
        <h2 id="processing-curve-title">Rotation curve</h2>
        <div className="pane-tools">
          <button type="button" className="pane-toggle" onClick={onExport} disabled={exporting || !points?.length}>
            Export CSV
          </button>
          <HelpTip label="About the rotation curve">
            <p>
              One point for each observation on this computer whose processing found a tangent velocity: R = R0 sin l and V = v_t + V0 sin l,
              all with the constants chosen under Tangent point. The grey dashed line is a flat curve at V0.
            </p>
            <p>
              The blue dashed line is the HI rotation curve of McClure-Griffiths and Dickey 2016 (ApJ 831, 124, §5.1), Θ(R)/Θ0 = 0.171 (R/R0) + 0.889
              for 3 to 8 kpc. It was derived with the IAU constants, so it is drawn only with them.
            </p>
            <p>A hollow point is a synthetic recording: simulated on the computer, not a measurement.</p>
            <p>The open observation is drawn larger. Point at a point to see its observation; click it, or press Enter on it, to open it.</p>
          </HelpTip>
        </div>
      </div>
      <div className="pane-body">
        {empty !== null || points === null ? <p className="pane-empty">{empty}</p> : <CurvePlot points={points} preset={preset} openId={openId} onOpen={onOpen} />}
      </div>
    </section>
  );
}
