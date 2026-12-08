/** Toolbar of the processing screen: observation, stage, view, CSV export and the processing state. */

import { displayName } from "../components/ObservationDetail";
import { Toggle } from "../components/PaneToggle";
import { formatDateTime, formatDuration } from "../lib/format";
import type { ObservationSummary } from "../lib/observation";
import type { LibraryEntry } from "../library/merge";
import { STAGES, type Stage } from "./plotData";
import type { View } from "./ProcessingPlots";

/** "Cygnus · 8 Dec 2026, 20:00 · 10 min · tracking". */
export function observationLabel(summary: ObservationSummary, reference = false): string {
  const duration = formatDuration(summary.spectrumCount * summary.format.integrationS);
  const mode = summary.pointing.mode === "tracking" ? "tracking" : "drift";
  return [displayName(summary), formatDateTime(summary.startedAt), duration, mode, ...(reference ? ["reference"] : [])].join(" · ");
}

type Props = {
  /** `null` until the library has loaded. */
  entries: LibraryEntry[] | null;
  selectedId: string;
  onSelect: (id: string) => void;
  /** The selected observation is on the server only. */
  onDownload: (() => void) | null;
  downloading: boolean;
  stage: Stage;
  onStage: (stage: Stage) => void;
  view: View;
  onView: (view: View) => void;
  onExport: (() => void) | null;
  exporting: boolean;
  running: boolean;
  processedAt: string | null;
};

export function ProcessingToolbar(props: Props) {
  const { entries, selectedId, onSelect, onDownload, downloading, stage, onStage, view, onView, onExport, exporting, running, processedAt } = props;
  const local = (entries ?? []).filter((entry) => entry.local);
  const remote = (entries ?? []).filter((entry) => !entry.local && entry.canDownload);

  return (
    <div className="live-toolbar">
      <div className="tb-field processing-picker" title="Observation">
        <label className="sr-only" htmlFor="processing-observation">
          Observation
        </label>
        <select id="processing-observation" value={selectedId} onChange={(event) => onSelect(event.target.value)} disabled={entries === null}>
          <option value="" disabled>
            {entries === null ? "Loading the observations…" : local.length + remote.length === 0 ? "No observations yet" : "Choose an observation"}
          </option>
          {local.length > 0 && (
            <optgroup label="On this computer">
              {local.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {observationLabel(entry.summary, entry.local?.meta.reference === true)}
                </option>
              ))}
            </optgroup>
          )}
          {remote.length > 0 && (
            <optgroup label="On the server (download to process)">
              {remote.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {observationLabel(entry.summary)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      {onDownload && (
        <button type="button" className="btn primary compact" onClick={onDownload} disabled={downloading}>
          {downloading ? "Downloading…" : "Download"}
        </button>
      )}

      <span className="pane-sep" aria-hidden="true" />
      <div className="processing-switch" role="group" aria-label="Stage">
        {STAGES.map((entry) => (
          <Toggle key={entry.id} pressed={stage === entry.id} onClick={() => onStage(entry.id)}>
            {entry.label}
          </Toggle>
        ))}
      </div>
      <span className="pane-sep" aria-hidden="true" />
      <div className="processing-switch" role="group" aria-label="View">
        <Toggle pressed={view === "spectrum"} onClick={() => onView("spectrum")}>
          Spectrum
        </Toggle>
        <Toggle pressed={view === "waterfall"} onClick={() => onView("waterfall")}>
          Waterfall
        </Toggle>
      </div>
      <button type="button" className="btn compact" onClick={onExport ?? undefined} disabled={!onExport || exporting} title="The Calibrated stage on the velocity grid, with the settings in a header">
        {exporting ? "Saving…" : "Export CSV"}
      </button>

      <p className="live-status idle" role="status">
        {/* `formatDateTime` ends in "HH:MM"; the date is in the CSV. */}
        {running ? "Processing…" : processedAt ? `Processed ${formatDateTime(processedAt).slice(-5)}` : ""}
      </p>
    </div>
  );
}
