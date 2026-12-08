/**
 * Spectrum plot: power or temperature against frequency.
 *
 * The primary series (the average) is drawn in colour with a heavy line, the context series (the
 * latest spectrum) in grey with a thin line. The cursor snaps to the nearest channel and reads out
 * every series; the arrow keys move it from the keyboard. Scrolling or dragging across the plot, or + and −,
 * zooms to a frequency range, and the value axis then fits that range only. Shaded bands and labelled
 * vertical markers can be laid over the series. All values are also listed in the table view.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatNumber } from "../lib/format";
import { HI_REST_HZ, type Unit } from "../lib/observation";
import {
  binFrequencyHz,
  clampWindow,
  linePath,
  niceTicks,
  paddedRange,
  tickDecimals,
  valuesInBand,
  zoomAbout,
  type FrequencyAxis,
} from "../lib/plot";
import { frequencyHz, lsrVelocityKms, velocityKms } from "../lib/velocity";
import { useElementSize } from "./useElementSize";

export type PlotSeries = {
  label: string;
  values: ArrayLike<number>;
  /**
   * `primary` is the series under study; `context` is a reference series drawn behind it; `fine` is a thin
   * light line drawn over the primary one; `dashed` a guide line.
   */
  tone: "primary" | "context" | "accent" | "fine" | "dashed";
};

/** A shaded frequency range [Hz]. */
export type PlotBand = { lowHz: number; highHz: number; label: string };
/** A labelled vertical line [Hz]; `quiet` draws it lighter, for a value shown only for comparison. */
export type PlotMarker = { hz: number; label: string; quiet?: boolean };

type Props = {
  axis: FrequencyAxis;
  unit: Unit;
  series: PlotSeries[];
  /** Accessible description of the plot. */
  description: string;
  /** Placeholder shown while there is nothing to draw. */
  placeholder?: string;
  /** Horizontal axis: frequency in MHz or Doppler velocity in km/s about `restFrequencyHz`. */
  xAxis?: "frequency" | "velocity";
  /** Rest frequency [Hz] for the velocity axis, the rest line and the offset readout. */
  restFrequencyHz?: number;
  /** LSR correction [km/s] of the dish direction; when set, the tooltip adds v_LSR. The axis stays topocentric. */
  lsrCorrectionKms?: number | null;
  /** Take the height from the container instead of the fixed height. */
  fill?: boolean;
  /** Reports the zoom window in Hz (whatever `xAxis` is), `null` when fully zoomed out. */
  onWindowChange?: (window: [number, number] | null) => void;
  bands?: PlotBand[];
  markers?: PlotMarker[];
  /** Title of the value axis; by default it follows `unit`. */
  valueLabel?: string;
  /** Title of the horizontal axis and the table's first column; by default it follows `xAxis`. */
  xLabel?: string;
  /** On the velocity axis, velocity increases to the right (the usual HI profile); by default frequency does. */
  velocityRight?: boolean;
};

/** Drawing order: the primary series over the context and guide lines, the fine line on top. */
const TONE_ORDER = ["context", "dashed", "accent", "primary", "fine"] as const;

const FIXED_HEIGHT = 300;
const MARGIN = { top: 26, right: 18, bottom: 40, left: 60 };
const TABLE_ROWS = 256;
/** Narrowest zoom, in channels. */
const MIN_ZOOM_CHANNELS = 8;

/** Index of the point nearest to the given frequency. */
function nearestIndex(axis: FrequencyAxis, points: number, hz: number): number {
  if (points <= 1) return 0;
  const first = binFrequencyHz(axis, points, 0);
  const step = binFrequencyHz(axis, points, 1) - first;
  return Math.min(points - 1, Math.max(0, Math.round((hz - first) / step)));
}

/** Block average to at most `rows` rows, for the table view. */
function reduce(values: ArrayLike<number>, rows: number): number[] {
  const block = Math.max(1, Math.ceil(values.length / rows));
  const reduced: number[] = [];
  for (let start = 0; start < values.length; start += block) {
    const end = Math.min(values.length, start + block);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += values[i];
    reduced.push(sum / (end - start));
  }
  return reduced;
}

/**
 * Value label. Values that need more than four decimals (raw SDR power is around 1e-7) are written
 * as 6.1e-8; `step`, the tick spacing, sets how many mantissa digits a tick label needs.
 */
function formatValue(value: number, digits: number, step?: number): string {
  if (digits <= 4) return formatNumber(value, digits);
  if (value === 0) return "0";
  const mantissa = step ? Math.floor(Math.log10(Math.abs(value))) - Math.floor(Math.log10(step)) : 2;
  return value.toExponential(Math.min(3, Math.max(0, mantissa)));
}

function megahertz(hz: number, digits = 3): string {
  return formatNumber(hz / 1e6, digits);
}

export function SpectrumPlot({
  axis,
  unit,
  series,
  description,
  placeholder,
  xAxis = "frequency",
  restFrequencyHz = HI_REST_HZ,
  lsrCorrectionKms = null,
  fill = false,
  onWindowChange,
  bands = [],
  markers = [],
  valueLabel,
  xLabel,
  velocityRight = false,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(wrapRef);
  const width = size.width;
  const HEIGHT = fill ? Math.max(size.height, 120) : FIXED_HEIGHT;
  const velocity = xAxis === "velocity";
  /** Frequency decreases to the right. */
  const flipped = velocity && velocityRight;
  const [hoverHz, setHoverHz] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  /** Zoomed frequency window [Hz]; `null` shows the full band. */
  const [view, setView] = useState<[number, number] | null>(null);
  const [drag, setDrag] = useState<{ start: number; end: number } | null>(null);
  const clipId = `plot-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const drawn = series.filter((entry) => entry.values.length > 0);
  const lead = drawn.find((entry) => entry.tone === "primary") ?? drawn[0];

  const fullLowHz = axis.centerFrequencyHz - axis.sampleRateHz / 2;
  const fullHighHz = fullLowHz + axis.sampleRateHz;
  const minZoomHz = (axis.sampleRateHz / axis.channels) * MIN_ZOOM_CHANNELS;
  const [lowHz, highHz] = view ?? [fullLowHz, fullHighHz];
  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 40);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const bottom = MARGIN.top + plotHeight;

  const windowChange = useRef(onWindowChange);
  useEffect(() => {
    windowChange.current = onWindowChange;
  });
  useEffect(() => windowChange.current?.(view), [view]);

  // A zoom belongs to one band; another observation starts from the full band.
  useEffect(() => setView(null), [axis.centerFrequencyHz, axis.sampleRateHz]);

  const [yLow, yHigh] = useMemo(
    () => paddedRange(drawn.map((entry) => (view ? valuesInBand(entry.values, axis, view[0], view[1]) : entry.values))),
    [drawn, view, axis],
  );
  /** Frequency at a fraction of the plot width from the left. */
  const hzAtFraction = (fraction: number) => (flipped ? highHz - fraction * (highHz - lowHz) : lowHz + fraction * (highHz - lowHz));
  const x = (hz: number) => MARGIN.left + ((flipped ? highHz - hz : hz - lowHz) / (highHz - lowHz)) * plotWidth;
  const y = (value: number) => MARGIN.top + (1 - (value - yLow) / (yHigh - yLow)) * plotHeight;

  // Tick labels are about 45 px wide; one tick per 60 px avoids overlap.
  // Velocity is linear in frequency, so its ticks sit at the frequencies of round velocities.
  const xTicks = velocity
    ? niceTicks(velocityKms(highHz, restFrequencyHz), velocityKms(lowHz, restFrequencyHz), Math.max(4, Math.floor(plotWidth / 60)))
    : niceTicks(lowHz / 1e6, highHz / 1e6, Math.max(4, Math.floor(plotWidth / 60)));
  const tickX = (tick: number) => x(velocity ? frequencyHz(tick, restFrequencyHz) : tick * 1e6);
  const yTicks = niceTicks(yLow, yHigh, 5);
  const xDigits = tickDecimals(xTicks);
  const yDigits = tickDecimals(yTicks);
  const valueDigits = yDigits + 1;

  const paths = drawn.map((entry) =>
    linePath(entry.values, (index) => x(binFrequencyHz(axis, entry.values.length, index)), y),
  );

  const unitLabel = valueLabel ?? (unit === "kelvin" ? "Temperature (K)" : "Power (raw units)");
  const xTitle = xLabel ?? (velocity ? "Velocity (km/s)" : "Frequency (MHz)");
  const xValue = (hz: number, digits: number) =>
    velocity ? formatNumber(velocityKms(hz, restFrequencyHz), digits) : megahertz(hz, digits);
  const showRestLine = restFrequencyHz > lowHz && restFrequencyHz < highHz;
  // HI is only the default line (typed rest frequencies differ by rounding); another one is labelled generically.
  const hi = Math.abs(restFrequencyHz - HI_REST_HZ) < 1e3;
  const restX = x(restFrequencyHz);

  // Cursor snaps to the nearest channel of the primary series.
  const snappedHz =
    hoverHz !== null && lead
      ? binFrequencyHz(axis, lead.values.length, nearestIndex(axis, lead.values.length, hoverHz))
      : null;
  const readout =
    snappedHz === null
      ? []
      : drawn.map((entry) => ({ entry, value: entry.values[nearestIndex(axis, entry.values.length, snappedHz)] }));

  const hzAt = (event: PointerEvent<SVGRectElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return hzAtFraction(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)));
  };

  const pointerDown = (event: PointerEvent<SVGRectElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const hz = hzAt(event);
    setDrag({ start: hz, end: hz });
  };

  const pointerMove = (event: PointerEvent<SVGRectElement>) => {
    const hz = hzAt(event);
    setHoverHz(hz);
    setDrag((current) => (current ? { ...current, end: hz } : current));
  };

  // A drag narrower than the minimum zoom is a click and leaves the view as it is.
  const pointerUp = () => {
    if (drag && Math.abs(drag.end - drag.start) >= minZoomHz) {
      setView([Math.min(drag.start, drag.end), Math.max(drag.start, drag.end)]);
    }
    setDrag(null);
  };

  /** Scales the visible width by `factor` about `anchorHz`; reaching the full band ends the zoom. */
  const zoomBy = (factor: number, anchorHz = snappedHz ?? (lowHz + highHz) / 2) =>
    setView(zoomAbout([lowHz, highHz], anchorHz, factor, [fullLowHz, fullHighHz], minZoomHz));

  // Scrolling up over the plot (or a trackpad pinch, which arrives with ctrlKey) zooms in about the
  // pointer, scrolling down zooms out, scrolling sideways moves the window.
  const wheel = (event: WheelEvent) => {
    const element = wrapRef.current;
    if (drawn.length === 0 || !element) return;
    event.preventDefault();
    const box = element.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left - MARGIN.left) / plotWidth));
    const scale = event.deltaMode === 1 ? 16 : 1; // Firefox reports lines instead of pixels.
    const zoomed = zoomAbout(
      [lowHz, highHz],
      hzAtFraction(fraction),
      Math.exp(event.deltaY * scale * (event.ctrlKey ? 0.01 : 0.0015)),
      [fullLowHz, fullHighHz],
      minZoomHz,
    );
    if (!zoomed || event.deltaX === 0) {
      setView(zoomed);
      return;
    }
    const span = zoomed[1] - zoomed[0];
    const shiftHz = ((event.deltaX * scale) / plotWidth) * span * (flipped ? -1 : 1);
    setView(clampWindow(zoomed[0] + span / 2 + shiftHz, span, [fullLowHz, fullHighHz], minZoomHz));
  };
  // React registers wheel listeners as passive, so only a native listener can keep the page from scrolling.
  const wheelRef = useRef(wheel);
  useEffect(() => {
    wheelRef.current = wheel;
  });
  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const listener = (event: WheelEvent) => wheelRef.current(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, []);

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!lead) return;
    const step = (axis.sampleRateHz / lead.values.length) * (event.shiftKey ? 10 : 1) * (flipped ? -1 : 1);
    const current = snappedHz ?? axis.centerFrequencyHz;
    const moves: Record<string, number> = {
      ArrowLeft: current - step,
      ArrowRight: current + step,
      Home: hzAtFraction(0),
      End: hzAtFraction(1),
    };
    const zooms: Record<string, number> = { "+": 0.5, "=": 0.5, "-": 2, _: 2 };
    if (event.key in moves) {
      event.preventDefault();
      setHoverHz(Math.min(highHz, Math.max(lowHz, moves[event.key])));
    } else if (event.key in zooms) {
      event.preventDefault();
      zoomBy(zooms[event.key]);
    } else if (event.key === "0") {
      setView(null);
    } else if (event.key === "Escape") {
      setHoverHz(null);
    }
  };

  const table = useMemo(() => {
    if (!tableOpen || !lead) return null;
    const reduced = drawn.map((entry) => reduce(entry.values, TABLE_ROWS));
    const rows = reduced[drawn.indexOf(lead)].length;
    return { reduced, rows, isReduced: lead.values.length > rows };
  }, [tableOpen, drawn, lead]);

  const tooltipOnLeft = snappedHz !== null && x(snappedHz) > MARGIN.left + plotWidth * 0.62;

  return (
    <figure className={fill ? "plot fill" : "plot"}>
      {drawn.length >= 2 && (
        <ul className="plot-legend">
          {drawn.map((entry) => (
            <li key={entry.label}>
              <svg className="key" viewBox="0 0 20 8" width="20" height="8" aria-hidden="true">
                <line className={`series ${entry.tone}`} x1="1" y1="4" x2="19" y2="4" />
              </svg>
              {entry.label}
            </li>
          ))}
        </ul>
      )}

      {drawn.length > 0 && (
        <div className="plot-tools">
          {view ? (
            <>
              <span>
                Showing {xValue(velocity ? highHz : lowHz, velocity ? 1 : 4)} to {xValue(velocity ? lowHz : highHz, velocity ? 1 : 4)}{" "}
                {velocity ? "km/s" : "MHz"}
              </span>
              <button type="button" className="btn" onClick={() => setView(null)}>
                Show full band
              </button>
            </>
          ) : (
            <span>Scroll over the plot to zoom in, or drag across it to pick a frequency range.</span>
          )}
        </div>
      )}

      <div
        className="plot-area"
        ref={wrapRef}
        tabIndex={drawn.length > 0 ? 0 : undefined}
        aria-label="Spectrum plot. Use the left and right arrow keys to read values, plus and minus to zoom, 0 for the full band."
        onKeyDown={keyDown}
        onFocus={() => setHoverHz((current) => current ?? axis.centerFrequencyHz)}
        onBlur={() => setHoverHz(null)}
      >
        <svg viewBox={`0 0 ${width} ${HEIGHT}`} width={width} height={HEIGHT} role="img" aria-label={description}>
          <defs>
            <clipPath id={clipId}>
              <rect x={MARGIN.left} y={MARGIN.top} width={plotWidth} height={plotHeight} />
            </clipPath>
          </defs>
          <text className="axis-title" x={MARGIN.left} y={14}>
            {unitLabel}
          </text>

          {yTicks.map((tick) => (
            <g key={tick}>
              <line className="grid" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
              <text className="tick" x={MARGIN.left - 8} y={y(tick) + 4} textAnchor="end">
                {formatValue(tick, yDigits, yTicks[1] - yTicks[0])}
              </text>
            </g>
          ))}

          <line className="baseline" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={bottom} y2={bottom} />
          {xTicks.map((tick) => (
            <g key={tick}>
              <line className="baseline" x1={tickX(tick)} x2={tickX(tick)} y1={bottom} y2={bottom + 5} />
              <text className="tick" x={tickX(tick)} y={bottom + 18} textAnchor="middle">
                {formatNumber(tick, xDigits)}
              </text>
            </g>
          ))}
          <text className="axis-title" x={MARGIN.left + plotWidth} y={HEIGHT - 4} textAnchor="end">
            {xTitle}
          </text>

          {showRestLine && (
            <g>
              <line className="rest-line" x1={restX} x2={restX} y1={MARGIN.top} y2={bottom} />
              <text
                className="rest-label"
                x={restX + (restX > MARGIN.left + plotWidth - 130 ? -6 : 6)}
                y={MARGIN.top + 11}
                textAnchor={restX > MARGIN.left + plotWidth - 130 ? "end" : "start"}
              >
                {hi ? "HI rest frequency" : "Rest frequency"}
              </text>
            </g>
          )}

          {/* Bands under the series, which are drawn in `TONE_ORDER`; points outside a zoom are clipped. */}
          <g clipPath={`url(#${clipId})`}>
            {drawn.length > 0 &&
              bands.map((band) => (
                <rect
                  key={band.label}
                  className="band"
                  x={Math.min(x(band.lowHz), x(band.highHz))}
                  y={MARGIN.top}
                  width={Math.abs(x(band.highHz) - x(band.lowHz))}
                  height={plotHeight}
                >
                  <title>{band.label}</title>
                </rect>
              ))}
            {TONE_ORDER.flatMap((tone) =>
              drawn.map((entry, index) =>
                entry.tone === tone ? <path key={entry.label} className={`series ${tone}`} d={paths[index]} /> : null,
              ),
            )}
            {drawn.length > 0 &&
              markers.map((marker, index) => {
                const mx = x(marker.hz);
                const left = mx > MARGIN.left + plotWidth - 130;
                const quiet = marker.quiet ? " quiet" : "";
                return (
                  <g key={marker.label}>
                    <line className={`marker${quiet}`} x1={mx} x2={mx} y1={MARGIN.top} y2={bottom} />
                    {/* One label per line of text, so neighbouring markers do not overprint. */}
                    <text className={`marker-label${quiet}`} x={mx + (left ? -6 : 6)} y={MARGIN.top + 24 + index * 15} textAnchor={left ? "end" : "start"}>
                      {marker.label}
                    </text>
                  </g>
                );
              })}
          </g>

          {drag && (
            <rect
              className="selection"
              x={Math.min(x(drag.start), x(drag.end))}
              y={MARGIN.top}
              width={Math.abs(x(drag.end) - x(drag.start))}
              height={plotHeight}
            />
          )}

          {drawn.length === 0 && (
            <text className="placeholder" x={MARGIN.left + plotWidth / 2} y={MARGIN.top + plotHeight / 2} textAnchor="middle">
              {placeholder ?? "No data to plot."}
            </text>
          )}

          {snappedHz !== null && (
            <g>
              <line className="crosshair" x1={x(snappedHz)} x2={x(snappedHz)} y1={MARGIN.top} y2={bottom} />
              {readout.map(({ entry, value }) =>
                Number.isFinite(value) ? (
                  <circle key={entry.label} className={`dot ${entry.tone}`} cx={x(snappedHz)} cy={y(value)} r={4.5} />
                ) : null,
              )}
            </g>
          )}

          {drawn.length > 0 && (
            <rect
              className="hit"
              x={MARGIN.left}
              y={MARGIN.top}
              width={plotWidth}
              height={plotHeight}
              onPointerDown={pointerDown}
              onPointerMove={pointerMove}
              onPointerUp={pointerUp}
              onPointerCancel={() => setDrag(null)}
              onPointerLeave={() => setHoverHz(null)}
            />
          )}
        </svg>

        {snappedHz !== null && (
          <div
            className="plot-tooltip"
            role="status"
            style={
              tooltipOnLeft
                ? { right: width - x(snappedHz) + 12, top: MARGIN.top + 6 }
                : { left: x(snappedHz) + 12, top: MARGIN.top + 6 }
            }
          >
            <p className="tooltip-x">
              {velocity
                ? `${formatNumber(velocityKms(snappedHz, restFrequencyHz), 2)} km/s`
                : `${megahertz(snappedHz)} MHz`}
            </p>
            <p className="tooltip-sub">
              {snappedHz >= restFrequencyHz ? "+" : "−"}
              {formatNumber(Math.abs(snappedHz - restFrequencyHz) / 1e3, 1)} kHz from {hi ? "HI" : "the rest frequency"}
            </p>
            {lsrCorrectionKms !== null && (
              <p className="tooltip-sub">
                v<sub>LSR</sub> {formatNumber(lsrVelocityKms(snappedHz, restFrequencyHz, lsrCorrectionKms), 2)} km/s
              </p>
            )}
            {readout.map(({ entry, value }) => (
              <p className="tooltip-row" key={entry.label}>
                <svg className="key" viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
                  <line className={`series ${entry.tone}`} x1="1" y1="4" x2="13" y2="4" />
                </svg>
                <strong>{Number.isFinite(value) ? formatValue(value, valueDigits) : "n/a"}</strong>
                <span>{entry.label}</span>
              </p>
            ))}
          </div>
        )}
      </div>

      {drawn.length > 0 && (
        <details className="plot-table" onToggle={(event) => setTableOpen(event.currentTarget.open)}>
          <summary>Show as table</summary>
          {table && lead && (
            <>
              {table.isReduced && (
                <p className="muted">
                  {lead.values.length} channels, block-averaged to {table.rows} rows.
                </p>
              )}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{xTitle}</th>
                      {drawn.map((entry) => (
                        <th scope="col" key={entry.label}>
                          {entry.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {/* Rows run in the order of the axis, left to right. */}
                    {Array.from({ length: table.rows }, (_, index) => (flipped ? table.rows - 1 - index : index)).map((row) => (
                      <tr key={row}>
                        <td>{xValue(binFrequencyHz(axis, table.rows, row), velocity ? 2 : 4)}</td>
                        {table.reduced.map((values, column) => (
                          <td key={drawn[column].label}>
                            {Number.isFinite(values[row]) ? formatValue(values[row], valueDigits) : ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </details>
      )}
    </figure>
  );
}
