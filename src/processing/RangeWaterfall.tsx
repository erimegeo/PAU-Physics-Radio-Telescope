/**
 * Waterfall of the ON recording (time downward) with the ON and reference ranges as bands across it,
 * the elapsed time at its top and bottom edges and the band's edge frequencies below it.
 * With `onChange` a band moves when dragged and resizes from its top or bottom edge; the focused band
 * moves with the arrow keys (one pixel row of spectra, Shift for ten) and Delete removes it.
 */

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { WaterfallPlot, WATERFALL_MARGINS } from "../components/WaterfallPlot";
import { formatClock, formatNumber } from "../lib/format";
import type { SpectrumFormat } from "../lib/observation";
import { moveBand, removeBand, resizeBand, type Band, type BandKind, type Bands } from "./ranges";
import type { RecordingRows } from "./useRecording";

export const BAND_NAMES: Record<BandKind, string> = { on: "ON", ref: "Reference" };

type Drag = { band: Band; mode: "move" | "start" | "end"; y: number; origin: Bands };

type Props = {
  recording: RecordingRows;
  format: SpectrumFormat;
  bands: Bands;
  showFlags: boolean;
  selected?: Band | null;
  onSelect?: (band: Band | null) => void;
  /** Makes the bands editable. */
  onChange?: (bands: Bands) => void;
};

export function RangeWaterfall({ recording, format, bands, showFlags, selected = null, onSelect, onChange }: Props) {
  const layerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const n = recording.count;
  const height = () => layerRef.current?.clientHeight || 1;

  const start = (event: PointerEvent<HTMLElement>, band: Band, mode: Drag["mode"]) => {
    if (!onChange || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { band, mode, y: event.clientY, origin: bands };
    onSelect?.(band);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || !onChange) return;
    const delta = Math.round(((event.clientY - d.y) / height()) * n);
    const [s, e] = d.origin[d.band.kind][d.band.index];
    onChange(
      d.mode === "move"
        ? moveBand(d.origin, d.band, delta, n)
        : resizeBand(d.origin, d.band, d.mode, (d.mode === "start" ? s : e) + delta, n),
    );
  };
  const end = () => {
    drag.current = null;
  };

  const keyDown = (event: KeyboardEvent<HTMLElement>, band: Band) => {
    if (!onChange) return;
    const step = Math.max(1, Math.ceil(n / height())) * (event.shiftKey ? 10 : 1);
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      onChange(moveBand(bands, band, event.key === "ArrowUp" ? -step : step, n));
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onChange(removeBand(bands, band));
      onSelect?.(null);
    }
  };

  const clock = (i: number) => formatClock(i * format.integrationS);
  const megahertz = (sign: number) => formatNumber((format.centerFrequencyHz + (sign * format.sampleRateHz) / 2) / 1e6, 3);
  return (
    <div className="range-waterfall">
      <div className="range-image">
        <WaterfallPlot
          rows={recording.rows}
          rowCount={n}
          bins={format.channels}
          axis={format}
          window={null}
          flagged={recording.flagged}
          showFlags={showFlags}
        />
        <span className="range-time start" style={{ width: WATERFALL_MARGINS.left - 6 }}>
          {clock(0)}
        </span>
        <span className="range-time end" style={{ width: WATERFALL_MARGINS.left - 6 }}>
          {clock(n)}
        </span>
        <div className="range-layer" ref={layerRef} style={{ left: WATERFALL_MARGINS.left, right: WATERFALL_MARGINS.right }}>
          {(["on", "ref"] as const).flatMap((kind) =>
            bands[kind].map(([s, e], index) => {
              const band = { kind, index };
              const isSelected = selected?.kind === kind && selected.index === index;
              const text = `${BAND_NAMES[kind]} range: spectra ${s} to ${e} (${clock(s)} to ${clock(e)})`;
              return (
                <div
                  key={`${kind}-${index}`}
                  className={`range-band ${kind}${isSelected ? " selected" : ""}${onChange ? " editable" : ""}`}
                  style={{ top: `${(s / n) * 100}%`, height: `${((e - s) / n) * 100}%` }}
                  title={text}
                  {...(onChange && {
                    role: "button",
                    tabIndex: 0,
                    "aria-pressed": isSelected,
                    "aria-label": `${text}. Arrow keys move it, Delete removes it.`,
                    onFocus: () => onSelect?.(band),
                    onKeyDown: (event: KeyboardEvent<HTMLElement>) => keyDown(event, band),
                    onPointerDown: (event: PointerEvent<HTMLElement>) => start(event, band, "move"),
                    onPointerMove: move,
                    onPointerUp: end,
                    onPointerCancel: end,
                  })}
                >
                  {onChange && (
                    <>
                      <span className="range-edge start" onPointerDown={(event) => start(event, band, "start")} />
                      <span className="range-edge end" onPointerDown={(event) => start(event, band, "end")} />
                    </>
                  )}
                </div>
              );
            }),
          )}
        </div>
      </div>
      <div className="range-axis" style={{ paddingLeft: WATERFALL_MARGINS.left, paddingRight: WATERFALL_MARGINS.right }}>
        <span>{megahertz(-1)}</span>
        <span>Frequency (MHz)</span>
        <span>{megahertz(1)}</span>
      </div>
    </div>
  );
}
