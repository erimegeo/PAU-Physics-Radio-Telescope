/** Pane header controls of the workspace pages: a pressed/unpressed toggle and a legend key. */

import type { ReactNode } from "react";
import type { PlotSeries } from "./SpectrumPlot";

/** Pressed/unpressed button in a pane header; `tone` adds the series' line key. */
export function Toggle({ pressed, onClick, tone, children }: { pressed: boolean; onClick: () => void; tone?: PlotSeries["tone"]; children: ReactNode }) {
  return (
    <button type="button" className="pane-toggle" aria-pressed={pressed} onClick={onClick}>
      {tone && (
        <svg className="key" viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
          <line className={`series ${tone}`} x1="1" y1="4" x2="13" y2="4" />
        </svg>
      )}
      {children}
    </button>
  );
}

/** A series' line, a vertical line (a burst, or a plot marker, `quiet` for a lighter one). */
export function Key({ tone, children }: { tone: PlotSeries["tone"] | "burst" | "marker" | "quiet-marker" | "literature"; children: ReactNode }) {
  return (
    <span className="pane-key">
      <svg className="key" viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
        {tone === "burst" || tone === "marker" || tone === "quiet-marker" ? (
          <line className={{ burst: "burst-line", marker: "marker", "quiet-marker": "marker quiet" }[tone]} x1="7" y1="0" x2="7" y2="8" />
        ) : (
          <line className={`series ${tone}`} x1="1" y1="4" x2="13" y2="4" />
        )}
      </svg>
      {children}
    </span>
  );
}
