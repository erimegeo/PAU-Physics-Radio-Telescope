import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { useAuth } from "../auth/session";
import { TextAreaField, TextField } from "../components/Field";
import { displayName, ObservationDetail, type SpectraState } from "../components/ObservationDetail";
import { Sparkline } from "../components/Sparkline";
import { formatDateTime, formatDuration } from "../lib/format";
import { meanSpectrum } from "../lib/spectra";
import { supabase } from "../lib/supabase";
import { useNav } from "../nav";
import {
  cursorOf,
  deleteObservation,
  downloadSpectra,
  listObservations,
  updateText,
  type RemoteObservation,
} from "./api";

const PAGE_SIZE = 50;
/** Files larger than this are not downloaded automatically; the user asks for them. */
const AUTO_DOWNLOAD_BYTES = 16 * 1024 * 1024;

type Note = { kind: "ok" | "error"; text: string };
type Mode = "view" | "edit" | "confirmDelete";

export function RecordsPage() {
  const auth = useAuth();
  const nav = useNav();
  const [items, setItems] = useState<RemoteObservation[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [spectra, setSpectra] = useState<SpectraState>({ status: "idle" });
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState({ targetName: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  /** Lets a late download response be ignored after the selection changes. */
  const downloadToken = useRef(0);

  const signedIn = auth.status === "signedIn";

  const load = useCallback(async (after: RemoteObservation[] | null) => {
    if (!supabase) return;
    setLoading(true);
    try {
      const before = after && after.length > 0 ? cursorOf(after[after.length - 1]) : undefined;
      const page = await listObservations(supabase, { before, limit: PAGE_SIZE });
      setItems(after ? [...after, ...page] : page);
      setHasMore(page.length === PAGE_SIZE);
      setFailure(null);
    } catch (error) {
      setFailure(`Could not load records: ${describeError(error)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (signedIn) void load(null);
    else {
      setItems(null);
      setSelectedId(null);
    }
  }, [signedIn, load]);

  const selected = items?.find((item) => item.summary.id === selectedId) ?? null;

  const fetchSpectra = useCallback(async (observation: RemoteObservation) => {
    if (!supabase) return;
    const token = ++downloadToken.current;
    setSpectra({ status: "loading" });
    try {
      const mean = meanSpectrum(await downloadSpectra(supabase, observation));
      if (token === downloadToken.current) setSpectra({ status: "ready", mean });
    } catch (error) {
      if (token === downloadToken.current) setSpectra({ status: "error", message: describeError(error) });
    }
  }, []);

  useEffect(() => {
    downloadToken.current += 1;
    setMode("view");
    setNote(null);
    const observation = items?.find((item) => item.summary.id === selectedId);
    if (!observation) {
      setSpectra({ status: "idle" });
    } else if (observation.summary.bytes > AUTO_DOWNLOAD_BYTES) {
      setSpectra({ status: "deferred" });
    } else {
      void fetchSpectra(observation);
    }
    // `items` is deliberately not a dependency: reloading the list does not download the selection again.
  }, [selectedId, fetchSpectra]);

  const canModify = selected !== null && auth.status === "signedIn" && (selected.createdBy === auth.userId || auth.role === "admin");

  const save = async () => {
    if (!selected || !supabase) return;
    setBusy(true);
    setNote(null);
    const text = { targetName: draft.targetName.trim(), notes: draft.notes.trim() };
    try {
      await updateText(supabase, selected.summary.id, text);
      setItems((current) =>
        (current ?? []).map((item) =>
          item.summary.id === selected.summary.id ? { ...item, summary: { ...item.summary, ...text } } : item,
        ),
      );
      setMode("view");
      setNote({ kind: "ok", text: "Changes saved." });
    } catch (error) {
      setNote({ kind: "error", text: `Could not save: ${describeError(error)}` });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!selected || !supabase) return;
    setBusy(true);
    try {
      await deleteObservation(supabase, selected);
      setItems((current) => (current ?? []).filter((item) => item.summary.id !== selected.summary.id));
      setSelectedId(null);
    } catch (error) {
      setNote({ kind: "error", text: `Could not delete: ${describeError(error)}` });
      setMode("view");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool">
      <header className="tool-head">
        <h1>Shared records</h1>
        <p className="lead">
          Every observation the team has uploaded. Everyone can see all of them; only the uploader or an admin can edit
          or delete one.
        </p>
      </header>

      {auth.status === "unconfigured" && (
        <p className="banner" role="status">
          This build has no remote database, so there are no shared records.
        </p>
      )}
      {auth.status === "loading" && <p className="muted">Checking session…</p>}
      {auth.status === "signedOut" && (
        <section className="panel empty">
          <p>Sign in to see the shared records.</p>
          <button type="button" className="btn primary" onClick={() => nav("account")}>
            Sign in
          </button>
        </section>
      )}

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      {signedIn && items && items.length === 0 && !loading && (
        <section className="panel empty">
          <p>Nothing has been uploaded yet. Record an observation and upload it from "Saved observations".</p>
          <button type="button" className="btn" onClick={() => void load(null)}>
            Yenile
          </button>
        </section>
      )}

      {signedIn && items && items.length > 0 && (
        <div className="split">
          <div className="list-column">
            <ul className="obs-list" aria-label="Shared records">
              {items.map((item) => (
                <li key={item.summary.id}>
                  <button
                    type="button"
                    className="obs-row"
                    aria-current={item.summary.id === selectedId ? "true" : undefined}
                    onClick={() => setSelectedId(item.summary.id)}
                  >
                    <Sparkline values={item.summary.preview} />
                    <span className="obs-text">
                      <span className="obs-title">{displayName(item.summary)}</span>
                      <span className="obs-sub">
                        {item.ownerName}, {formatDateTime(item.summary.startedAt)},{" "}
                        {formatDuration(item.summary.spectrumCount * item.summary.format.integrationS)}
                      </span>
                    </span>
                    {item.summary.interrupted && (
                      <span className="chips">
                        <span className="chip warn">Interrupted</span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <div className="actions">
              {hasMore && (
                <button type="button" className="btn" onClick={() => void load(items)} disabled={loading}>
                  {loading ? "Loading…" : "Load more"}
                </button>
              )}
              <button type="button" className="btn" onClick={() => void load(null)} disabled={loading}>
                Yenile
              </button>
              <span className="muted">Showing {items.length} records</span>
            </div>
          </div>

          {selected ? (
            <ObservationDetail
              summary={selected.summary}
              spectra={spectra}
              onLoad={() => void fetchSpectra(selected)}
              facts={[
                { label: "Uploaded by", value: selected.ownerName },
                { label: "Uploaded", value: formatDateTime(selected.createdAt) },
              ]}
            >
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
                    id="record-target"
                    label="Target name"
                    value={draft.targetName}
                    onChange={(targetName) => setDraft((current) => ({ ...current, targetName }))}
                    error={[...draft.targetName].length > 120 ? "At most 120 characters." : undefined}
                  />
                  <TextAreaField
                    id="record-notes"
                    label="Notes"
                    rows={4}
                    maxLength={4000}
                    value={draft.notes}
                    onChange={(notes) => setDraft((current) => ({ ...current, notes }))}
                  />
                  <p className="field-hint">Only the target name and notes can change; measurement fields are fixed in the record.</p>
                  <div className="actions">
                    <button type="submit" className="btn primary" disabled={busy || [...draft.targetName].length > 120}>
                      {busy ? "Saving…" : "Save changes"}
                    </button>
                    <button type="button" className="btn" onClick={() => setMode("view")} disabled={busy}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {mode === "confirmDelete" && (
                <div className="banner" role="alertdialog" aria-label="Confirm deletion">
                  <p>
                    This observation and its spectrum file will be deleted from the server for the whole team and cannot
                    be recovered. The local copy on the uploader's computer is not touched.
                  </p>
                  <div className="actions">
                    <button type="button" className="btn danger" onClick={remove} disabled={busy}>
                      {busy ? "Deleting…" : "Delete from server"}
                    </button>
                    <button type="button" className="btn" onClick={() => setMode("view")} disabled={busy}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {mode === "view" && canModify && (
                <div className="actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setDraft({ targetName: selected.summary.targetName, notes: selected.summary.notes });
                      setNote(null);
                      setMode("edit");
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setNote(null);
                      setMode("confirmDelete");
                    }}
                  >
                    Delete from server
                  </button>
                </div>
              )}
            </ObservationDetail>
          ) : (
            <section className="panel empty">
              <p>Select an observation to see its spectrum and details.</p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
