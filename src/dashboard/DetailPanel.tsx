/**
 * Detail of the selected observation beside the list: mean spectrum and metadata, editing of name
 * and notes, invalidation, restoration and deletion of the local copy. Mounted with `key={entry.id}`,
 * so its state starts fresh for every selection.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { TextAreaField, TextField } from "../components/Field";
import { ObservationDetail, type SpectraState } from "../components/ObservationDetail";
import { formatDateTime } from "../lib/format";
import { insideTauri } from "../lib/api";
import { markForServer } from "../lib/observation";
import { decodeSpectra, meanSpectrum } from "../lib/spectra";
import { serverOrigin, supabase } from "../lib/supabase";
import type { LibraryEntry } from "../library/merge";
import { observeDeleteLocal, observeReadSpectra, observeUpdateText } from "../observe/api";
import { packsList, type InstalledPack } from "../packs/api";
import { downloadSpectra, invalidateObservation, restoreObservation, updateText } from "../records/api";
import { EntryChips } from "./ObservationList";
import { allowedActions, deleteConfirmText, invalidatedText, locationText, type Viewer } from "./view";

/** Size above which a cloud spectrum file is downloaded only on request [bytes]. */
const AUTO_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const MAX_TARGET_NAME = 120;
const MAX_NOTES = 4000;
const MAX_REASON = 500;

type Mode = "view" | "edit" | "invalidate" | "confirmDelete";
type Note = { kind: "ok" | "error"; text: string };

const length = (text: string) => [...text].length;

/** Mean spectrum at full resolution: from the local file if present, else from the server. */
function useSpectra(entry: LibraryEntry): [SpectraState, () => void] {
  const [spectra, setSpectra] = useState<SpectraState>({ status: "idle" });
  const latest = useRef(entry);
  const token = useRef(0);
  useEffect(() => {
    latest.current = entry;
  }, [entry]);

  const load = useCallback(async () => {
    const current = latest.current;
    const mine = ++token.current;
    setSpectra({ status: "loading" });
    try {
      let mean: Float32Array;
      if (current.local) {
        mean = meanSpectrum(decodeSpectra(await observeReadSpectra(current.id), current.summary.format.channels));
      } else if (current.remote && supabase) {
        mean = meanSpectrum(await downloadSpectra(supabase, current.remote));
      } else {
        if (mine === token.current) setSpectra({ status: "idle" });
        return;
      }
      if (mine === token.current) setSpectra({ status: "ready", mean });
    } catch (error) {
      if (mine === token.current) setSpectra({ status: "error", message: describeError(error) });
    }
  }, []);

  const hasLocal = entry.local !== null;
  const bytes = entry.summary.bytes;
  useEffect(() => {
    if (!hasLocal && bytes > AUTO_DOWNLOAD_BYTES) setSpectra({ status: "deferred" });
    else void load();
    return () => {
      token.current += 1;
    };
  }, [hasLocal, bytes, load]);

  return [spectra, load];
}

/** The installed pack record of the entry's sky model, for its attribution; `null` while unknown or not installed. */
function useSkyPack(entry: LibraryEntry): InstalledPack | null {
  const [pack, setPack] = useState<InstalledPack | null>(null);
  const sky = entry.summary.sky ?? null;
  const name = sky?.name;
  useEffect(() => {
    if (!name || !insideTauri()) return;
    let cancelled = false;
    packsList()
      .then((packs) => !cancelled && setPack(packs.find((p) => p.name === name) ?? null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [name]);
  return pack;
}

type Props = {
  entry: LibraryEntry;
  viewer: Viewer;
  /** An upload or download of this entry is running. */
  busy: boolean;
  onClose: () => void;
  /** Reloads the list after a change. */
  refresh: () => Promise<void>;
  /** Runs a change in the library's operation queue, so it never overlaps a sync, upload or download. */
  queue: <T>(operation: () => Promise<T>) => Promise<T>;
};

export function DetailPanel({ entry, viewer, busy, onClose, refresh, queue }: Props) {
  const [spectra, loadSpectra] = useSpectra(entry);
  const skyPack = useSkyPack(entry);
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState({ targetName: "", notes: "" });
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const actions = allowedActions(entry, viewer);
  const { summary, remote, local, invalidation } = entry;
  const disabled = working || busy;

  const run = async (operation: () => Promise<Note | null>) => {
    setWorking(true);
    setNote(null);
    try {
      const result = await queue(operation);
      setMode("view");
      setNote(result);
    } catch (error) {
      setNote({ kind: "error", text: describeError(error) });
    } finally {
      setWorking(false);
      await refresh();
    }
  };

  const save = () =>
    run(async () => {
      const targetName = draft.targetName.trim();
      const notes = draft.notes.trim();
      if (actions.edit === "cloud") {
        if (!supabase) throw new Error("No server is configured.");
        await updateText(supabase, entry.id, { targetName, notes });
        if (local) {
          try {
            await observeUpdateText(entry.id, targetName, notes);
          } catch (error) {
            return {
              kind: "error",
              text: `Saved on the server. The copy on this computer follows at the next sync: ${describeError(error)}`,
            };
          }
        }
      } else {
        await observeUpdateText(entry.id, targetName, notes);
      }
      return { kind: "ok", text: "Changes saved." };
    });

  const invalidate = () =>
    run(async () => {
      if (!supabase) throw new Error("No server is configured.");
      await invalidateObservation(supabase, entry.id, reason);
      return { kind: "ok", text: "Marked invalid for the whole team." };
    });

  const restore = () =>
    run(async () => {
      if (!supabase) throw new Error("No server is configured.");
      await restoreObservation(supabase, entry.id);
      return { kind: "ok", text: "Restored. The observation is valid again." };
    });

  const deleteLocal = () =>
    run(async () => {
      await observeDeleteLocal(entry.id);
      // A local-only entry leaves the list, which closes this panel; a cloud copy stays selected.
      return { kind: "ok", text: "The copy on this computer was deleted." };
    });

  const facts = [{ label: "Location", value: locationText(entry, viewer) }];
  if (remote) {
    facts.push({ label: "Uploaded by", value: remote.ownerName });
    facts.push({ label: "Uploaded", value: formatDateTime(remote.createdAt) });
  } else if (viewer.remoteBuild && local) {
    // A mark written for another server says nothing about the configured one.
    const mark = markForServer(local.sync, serverOrigin);
    if (mark) facts.push({ label: "Uploaded", value: formatDateTime(mark.uploadedAt) });
  }
  if (invalidation) {
    const by = invalidation.byName ? `, by ${invalidation.byName}` : "";
    facts.push({ label: "Invalidated", value: `${formatDateTime(invalidation.at)}${by}` });
  }

  const nameError = length(draft.targetName.trim()) > MAX_TARGET_NAME ? `At most ${MAX_TARGET_NAME} characters.` : undefined;
  const reasonLength = length(reason.trim());

  return (
    <ObservationDetail
      summary={summary}
      spectra={spectra}
      onLoad={() => void loadSpectra()}
      badges={<EntryChips entry={entry} />}
      skyPack={skyPack}
      facts={facts}
      onClose={onClose}
    >
      {invalidation && (
        <div className="banner error" role="note">
          <p>
            {invalidatedText(invalidation.reason, local !== null)}
          </p>
          {local && mode === "view" && (
            <div className="actions">
              <button type="button" className="btn danger" onClick={() => setMode("confirmDelete")} disabled={disabled}>
                Delete local copy
              </button>
            </div>
          )}
        </div>
      )}

      {entry.differs && (
        <p className="banner" role="note">
          <strong>Differs from the server copy.</strong> The spectrum file on this computer has a different SHA-256 digest
          from the one on the server. Nothing is changed automatically.
        </p>
      )}

      {summary.interrupted && (
        <p className="banner" role="note">
          This recording was not closed cleanly (the app quit while recording). The spectra already on disk were
          recovered; the last partial spectrum was dropped.
        </p>
      )}

      {note && (
        <p className={`banner ${note.kind === "error" ? "error" : "ok"}`} role={note.kind === "error" ? "alert" : "status"}>
          {note.text}
        </p>
      )}

      {mode === "edit" && (
        <form
          className="edit"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <TextField
            id="detail-target"
            label="Target name"
            value={draft.targetName}
            onChange={(targetName) => setDraft((current) => ({ ...current, targetName }))}
            error={nameError}
          />
          <TextAreaField
            id="detail-notes"
            label="Notes"
            rows={4}
            maxLength={MAX_NOTES}
            value={draft.notes}
            onChange={(notes) => setDraft((current) => ({ ...current, notes }))}
          />
          <p className="field-hint">
            {actions.edit === "cloud"
              ? "Saved on the server first, then on this computer. Measurement fields cannot change."
              : "Saved on this computer. Measurement fields cannot change."}
          </p>
          <div className="actions">
            <button type="submit" className="btn primary" disabled={disabled || nameError !== undefined}>
              {working ? "Saving…" : "Save changes"}
            </button>
            <button type="button" className="btn" onClick={() => setMode("view")} disabled={working}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {mode === "invalidate" && (
        <form
          className="edit"
          onSubmit={(event) => {
            event.preventDefault();
            void invalidate();
          }}
        >
          <p className="muted">
            The observation and its spectrum file stay on the server and in the list, marked invalid for the whole team.
            Only an admin can restore it.
          </p>
          <TextAreaField
            id="detail-reason"
            label="Reason"
            rows={3}
            maxLength={MAX_REASON}
            value={reason}
            onChange={setReason}
            hint={`Required, at most ${MAX_REASON} characters (${reasonLength} of ${MAX_REASON}).`}
          />
          <div className="actions">
            <button type="submit" className="btn danger" disabled={disabled || reasonLength === 0 || reasonLength > MAX_REASON}>
              {working ? "Invalidating…" : "Invalidate"}
            </button>
            <button type="button" className="btn" onClick={() => setMode("view")} disabled={working}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {mode === "confirmDelete" && (
        <div className="banner" role="alertdialog" aria-label="Confirm deletion">
          <p>{deleteConfirmText(entry, viewer)}</p>
          <div className="actions">
            <button type="button" className="btn danger" onClick={() => void deleteLocal()} disabled={disabled}>
              {working ? "Deleting…" : "Delete"}
            </button>
            <button type="button" className="btn" onClick={() => setMode("view")} disabled={working}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === "view" && (actions.edit || actions.invalidate || actions.restore || (actions.deleteLocal && !invalidation)) && (
        <div className="actions">
          {actions.edit && (
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => {
                // The cloud copy is edited from its own text, which the local copy may not yet carry.
                const source = actions.edit === "cloud" && remote ? remote.summary : summary;
                setDraft({ targetName: source.targetName, notes: source.notes });
                setNote(null);
                setMode("edit");
              }}
            >
              Edit
            </button>
          )}
          {actions.restore && (
            <button type="button" className="btn" onClick={() => void restore()} disabled={disabled}>
              {working ? "Restoring…" : "Restore"}
            </button>
          )}
          {actions.invalidate && (
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => {
                setReason("");
                setNote(null);
                setMode("invalidate");
              }}
            >
              Invalidate
            </button>
          )}
          {actions.deleteLocal && !invalidation && (
            <button type="button" className="btn" onClick={() => setMode("confirmDelete")} disabled={disabled}>
              Delete local copy
            </button>
          )}
        </div>
      )}
    </ObservationDetail>
  );
}
