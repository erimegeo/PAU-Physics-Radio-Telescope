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

export function Key({ tone, children }: { tone: PlotSeries["tone"] | "burst"; children: ReactNode }) {
  return (
    <span className="pane-key">
      <svg className="key" viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
        {tone === "burst" ? (
          <line className="burst-line" x1="7" y1="0" x2="7" y2="8" />
        ) : (
          <line className={`series ${tone}`} x1="1" y1="4" x2="13" y2="4" />
        )}
      </svg>
      {children}
    </span>
  );
}
