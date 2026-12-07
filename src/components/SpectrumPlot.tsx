/**
 * Spectrum plot: power or temperature against frequency.
 *
 * The primary series (the average) is drawn in colour with a heavy line, the context series (the
 * latest spectrum) in grey with a thin line. The cursor snaps to the nearest channel and reads out
 * every series; the arrow keys move it from the keyboard. Scrolling or dragging across the plot, or + and −,
 * zooms to a frequency range, and the value axis then fits that range only. All values are also
 * listed in the table view.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { formatNumber } from "../lib/format";
import type { Unit } from "../lib/observation";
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

/** Rest frequency of the HI 21 cm hyperfine transition [Hz] (Hellwig et al. 1970; S32). Same value as in `rt-core`. */
export const HI_REST_HZ = 1_420_405_751.768;

export type PlotSeries = {
  label: string;
  values: ArrayLike<number>;
  /** `primary` is the series under study; `context` is a reference series drawn behind it. */
  tone: "primary" | "context";
};

type Props = {
  axis: FrequencyAxis;
  unit: Unit;
  series: PlotSeries[];
  /** Accessible description of the plot. */
  description: string;
  /** Placeholder shown while there is nothing to draw. */
  placeholder?: string;
};

const HEIGHT = 300;
const MARGIN = { top: 26, right: 18, bottom: 40, left: 60 };
const TABLE_ROWS = 256;
/** Narrowest zoom, in channels. */
const MIN_ZOOM_CHANNELS = 8;

function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(Math.round(element.clientWidth) || 720);
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width;
      if (measured) setWidth(Math.round(measured));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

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

export function SpectrumPlot({ axis, unit, series, description, placeholder }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const width = useWidth(wrapRef);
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

  // A zoom belongs to one band; another observation starts from the full band.
  useEffect(() => setView(null), [axis.centerFrequencyHz, axis.sampleRateHz]);

  const [yLow, yHigh] = useMemo(
    () => paddedRange(drawn.map((entry) => (view ? valuesInBand(entry.values, axis, view[0], view[1]) : entry.values))),
    [drawn, view, axis],
  );
  const x = (hz: number) => MARGIN.left + ((hz - lowHz) / (highHz - lowHz)) * plotWidth;
  const y = (value: number) => MARGIN.top + (1 - (value - yLow) / (yHigh - yLow)) * plotHeight;

  // Tick labels are about 45 px wide; one tick per 60 px avoids overlap.
  const xTicks = niceTicks(lowHz / 1e6, highHz / 1e6, Math.max(4, Math.floor(plotWidth / 60)));
  const yTicks = niceTicks(yLow, yHigh, 5);
  const xDigits = tickDecimals(xTicks);
  const yDigits = tickDecimals(yTicks);
  const valueDigits = yDigits + 1;

  const paths = drawn.map((entry) =>
    linePath(entry.values, (index) => x(binFrequencyHz(axis, entry.values.length, index)), y),
  );

  const unitLabel = unit === "kelvin" ? "Temperature (K)" : "Power (raw units)";
  const showRestLine = HI_REST_HZ > lowHz && HI_REST_HZ < highHz;
  const restX = x(HI_REST_HZ);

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
    const fraction = (event.clientX - bounds.left) / bounds.width;
    return lowHz + Math.min(1, Math.max(0, fraction)) * (highHz - lowHz);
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
      lowHz + fraction * (highHz - lowHz),
      Math.exp(event.deltaY * scale * (event.ctrlKey ? 0.01 : 0.0015)),
      [fullLowHz, fullHighHz],
      minZoomHz,
    );
    if (!zoomed || event.deltaX === 0) {
      setView(zoomed);
      return;
    }
    const span = zoomed[1] - zoomed[0];
    const shiftHz = ((event.deltaX * scale) / plotWidth) * span;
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
    const step = (axis.sampleRateHz / lead.values.length) * (event.shiftKey ? 10 : 1);
    const current = snappedHz ?? axis.centerFrequencyHz;
    const moves: Record<string, number> = {
      ArrowLeft: current - step,
      ArrowRight: current + step,
      Home: lowHz,
      End: highHz,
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
    <figure className="plot">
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
                Showing {megahertz(lowHz, 4)} to {megahertz(highHz, 4)} MHz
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
              <line className="baseline" x1={x(tick * 1e6)} x2={x(tick * 1e6)} y1={bottom} y2={bottom + 5} />
              <text className="tick" x={x(tick * 1e6)} y={bottom + 18} textAnchor="middle">
                {formatNumber(tick, xDigits)}
              </text>
            </g>
          ))}
          <text className="axis-title" x={MARGIN.left + plotWidth} y={HEIGHT - 4} textAnchor="end">
            Frequency (MHz)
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
                HI rest frequency
              </text>
            </g>
          )}

          {/* Context series first, so that the primary series is drawn on top; points outside a zoom are clipped. */}
          <g clipPath={`url(#${clipId})`}>
            {drawn.map((entry, index) =>
              entry.tone === "context" ? <path key={entry.label} className="series context" d={paths[index]} /> : null,
            )}
            {drawn.map((entry, index) =>
              entry.tone === "primary" ? <path key={entry.label} className="series primary" d={paths[index]} /> : null,
            )}
          </g>

          {drag && (
            <rect
              className="selection"
              x={x(Math.min(drag.start, drag.end))}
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
            <p className="tooltip-x">{megahertz(snappedHz)} MHz</p>
            <p className="tooltip-sub">
              {snappedHz >= HI_REST_HZ ? "+" : "−"}
              {formatNumber(Math.abs(snappedHz - HI_REST_HZ) / 1e3, 1)} kHz from HI
            </p>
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
                      <th scope="col">Frequency (MHz)</th>
                      {drawn.map((entry) => (
                        <th scope="col" key={entry.label}>
                          {entry.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: table.rows }, (_, row) => (
                      <tr key={row}>
                        <td>{megahertz(binFrequencyHz(axis, table.rows, row), 4)}</td>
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
