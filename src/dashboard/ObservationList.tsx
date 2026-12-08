/** Rows of the Dashboard list: location icon (upload or download button), name, start, duration, size, notes. */

import { displayName } from "../components/ObservationDetail";
import { formatBytes, formatDateTime, formatDuration } from "../lib/format";
import type { LibraryEntry } from "../library/merge";
import { ComputerIcon, ServerIcon, Spinner } from "./icons";
import { firstLine, iconState, sizeOf, type Viewer } from "./view";

/** Interrupted, invalid, digest-mismatch and reference marks, shared by the row and the detail panel. */
export function EntryChips({ entry }: { entry: LibraryEntry }) {
  const { summary, invalidation, differs } = entry;
  const reference = entry.local?.meta.reference === true;
  if (!summary.interrupted && !invalidation && !differs && !reference) return null;
  return (
    <span className="chips">
      {invalidation && <span className="chip warn">Invalid</span>}
      {differs && (
        <span className="chip warn" title="Differs from the server copy">
          Differs
        </span>
      )}
      {summary.interrupted && <span className="chip">Interrupted</span>}
      {reference && (
        <span className="chip" title="Recorded off the target, as a reference for the bandpass">
          Reference
        </span>
      )}
    </span>
  );
}

function LocationCell({
  entry,
  viewer,
  busy,
  onAction,
}: {
  entry: LibraryEntry;
  viewer: Viewer;
  busy: boolean;
  onAction: (action: "upload" | "download") => void;
}) {
  const icon = iconState(entry, viewer, busy);
  if (icon.busyLabel) {
    return (
      <span className="loc busy" role="status">
        <Spinner />
        <span>{icon.busyLabel}</span>
      </span>
    );
  }
  const icons = (
    <>
      {icon.computer && <ComputerIcon />}
      {icon.server && <ServerIcon />}
    </>
  );
  const { action } = icon;
  if (action) {
    return (
      <button type="button" className="loc action" aria-label={icon.label} title={icon.label} onClick={() => onAction(action)}>
        {icons}
      </button>
    );
  }
  return (
    <span className="loc" role="img" aria-label={icon.label} title={icon.label}>
      {icons}
    </span>
  );
}

type Props = {
  entries: LibraryEntry[];
  viewer: Viewer;
  busyIds: Set<string>;
  selectedId: string | null;
  /** Last upload or download error per entry, shown under its row. */
  errors: Record<string, string>;
  onSelect: (id: string) => void;
  onAction: (id: string, action: "upload" | "download") => void;
};

export function ObservationList({ entries, viewer, busyIds, selectedId, errors, onSelect, onAction }: Props) {
  return (
    <ul className="lib-list" aria-label="Recent observations">
      {entries.map((entry) => {
        const { summary, invalidation } = entry;
        const notes = firstLine(summary.notes);
        const error = errors[entry.id];
        return (
          <li key={entry.id} className={`lib-row${invalidation ? " invalid" : ""}`}>
            <LocationCell
              entry={entry}
              viewer={viewer}
              busy={busyIds.has(entry.id)}
              onAction={(action) => onAction(entry.id, action)}
            />
            <button
              type="button"
              className="lib-open"
              aria-current={entry.id === selectedId ? "true" : undefined}
              onClick={() => onSelect(entry.id)}
            >
              <span className="lib-text">
                <span className="lib-title">
                  <span className="lib-name">{displayName(summary)}</span>
                  <EntryChips entry={entry} />
                </span>
                {invalidation && <span className="lib-reason">{invalidation.reason}</span>}
                {notes && <span className="lib-notes">{notes}</span>}
              </span>
              <span className="lib-stats">
                <span className="lib-start">{formatDateTime(summary.startedAt)}</span>
                <span className="lib-duration">{formatDuration(summary.spectrumCount * summary.format.integrationS)}</span>
                <span className="lib-size">{formatBytes(sizeOf(entry))}</span>
              </span>
            </button>
            {error && (
              <p className="lib-error" role="alert">
                {error}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
