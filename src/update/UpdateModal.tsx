/** The update dialog: offered version, release notes, download progress and restart. */

import { useEffect, useRef, type ReactNode } from "react";
import { ReleaseNotes } from "./notes";
import { canInstall, canRestart } from "./state";
import type { Offer, Updater } from "./useUpdater";
import {
  dialogTitle,
  progressFraction,
  progressText,
  RECORDING_BLOCK,
  recordedDataChanges,
  releaseSummary,
  versionHeading,
} from "./view";

function RecordedDataCallout({ offer }: { offer: Offer }) {
  const changes = recordedDataChanges(offer.notes);
  if (changes.length === 0) return null;
  return (
    <section className="update-callout" aria-labelledby="update-recorded-data">
      <h3 id="update-recorded-data">Recorded data</h3>
      {changes.map((change) => (
        <div key={change.version}>
          {changes.length > 1 && <p className="update-callout__version">Version {change.version}</p>}
          <ReleaseNotes body={change.text} />
        </div>
      ))}
    </section>
  );
}

function VersionNotes({ body }: { body: string }) {
  return body.trim() ? <ReleaseNotes body={body} /> : <p className="muted">No release notes.</p>;
}

function NotesList({ offer }: { offer: Offer }) {
  const notes = offer.notes;
  if (notes.length === 1) {
    return (
      <div className="update-notes" tabIndex={0} aria-label="Release notes">
        <section className="release">
          <h3 className="release__title">{versionHeading(notes[0].version, notes[0].date)}</h3>
          <VersionNotes body={notes[0].body} />
        </section>
      </div>
    );
  }
  // Skipped versions, newest first; only the newest is expanded.
  return (
    <div className="update-notes" tabIndex={0} aria-label="Release notes">
      {notes.map((note, index) => (
        <details className="release" key={note.version} open={index === 0}>
          <summary>
            <h3 className="release__title">{versionHeading(note.version, note.date)}</h3>
          </summary>
          <VersionNotes body={note.body} />
        </details>
      ))}
    </div>
  );
}

function Progress({ received, total }: { received: number; total: number | null }) {
  const fraction = progressFraction(received, total);
  return (
    <div className="update-progress">
      {fraction !== null && (
        <div
          className="meter"
          role="progressbar"
          aria-label="Download"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <span style={{ width: `${fraction * 100}%` }} />
        </div>
      )}
      <p className="update-progress__text" aria-live="polite">
        {progressText(received, total)}
      </p>
    </div>
  );
}

export function UpdateModal({ updater }: { updater: Updater }) {
  const { state, offer } = updater;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  // The state machine owns `open`; the dialog follows it after every render. This also reopens the
  // dialog if the browser closed it on its own while leaving is not allowed (during the download).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (state.open && !dialog.open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      dialog.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)")?.focus();
    } else if (!state.open && dialog.open) {
      dialog.close();
    }
  });

  // A new phase brings new buttons; move focus to the main action of the open dialog.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)")?.focus();
  }, [state.phase]);

  const restoreFocus = () => {
    returnFocus.current?.focus();
    returnFocus.current = null;
  };

  const release = state.phase === "available" || state.phase === "downloading" || state.phase === "installed";
  const current = updater.currentVersion ?? offer?.currentVersion ?? null;

  let body: ReactNode = null;
  let actions: ReactNode = null;
  if (release) {
    body = (
      <>
        {offer && current && (
          <p className="update-dialog__summary">{releaseSummary(current, offer.date, offer.sizeBytes)}</p>
        )}
        {offer && <RecordedDataCallout offer={offer} />}
        {offer && <NotesList offer={offer} />}
        {state.phase === "downloading" && <Progress received={state.received} total={state.total} />}
        {state.phase === "installed" && (
          <p className="update-dialog__summary">The update is installed. Restart the app to finish.</p>
        )}
        {state.recording && state.phase !== "downloading" && <p className="update-dialog__hint">{RECORDING_BLOCK}</p>}
        {updater.restartError && <p className="banner error">{updater.restartError}</p>}
      </>
    );
    actions =
      state.phase === "installed" ? (
        <>
          <button type="button" className="btn primary" data-autofocus disabled={!canRestart(state)} onClick={updater.restart}>
            Restart now
          </button>
          <button type="button" className="btn" onClick={updater.later}>
            Later
          </button>
        </>
      ) : (
        <>
          <button type="button" className="btn primary" data-autofocus disabled={!canInstall(state)} onClick={updater.install}>
            Download and install
          </button>
          <button type="button" className="btn" disabled={state.phase === "downloading"} onClick={updater.later}>
            Later
          </button>
        </>
      );
  } else {
    if (state.phase === "checking") {
      body = <p className="update-dialog__summary">Looking for a new version.</p>;
    } else if (state.phase === "idle") {
      body = current && <p className="update-dialog__summary">Version {current} is the newest release.</p>;
    } else if (state.phase === "error") {
      body = <p className="banner error">{state.error}</p>;
    }
    actions = (
      <>
        {state.phase === "error" && (
          <button type="button" className="btn primary" data-autofocus onClick={updater.checkNow}>
            Try again
          </button>
        )}
        <button type="button" className="btn" data-autofocus={state.phase !== "error" || undefined} onClick={updater.later}>
          Close
        </button>
      </>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      className="update-dialog"
      aria-labelledby="update-dialog-title"
      onCancel={(event) => {
        // Escape means Later; the state machine decides whether the dialog may close.
        event.preventDefault();
        updater.later();
      }}
      onClose={() => {
        if (state.open) updater.later();
        restoreFocus();
      }}
    >
      <div className="update-dialog__body">
        <h2 id="update-dialog-title">{dialogTitle(state)}</h2>
        {body}
        <div className="actions update-dialog__actions">{actions}</div>
      </div>
    </dialog>
  );
}
