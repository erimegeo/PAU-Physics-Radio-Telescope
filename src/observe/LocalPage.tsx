import { useCallback, useEffect, useState } from "react";
import { describeError } from "../auth/messages";
import { useAuth } from "../auth/session";
import { displayName, ObservationDetail, type SpectraState } from "../components/ObservationDetail";
import { Sparkline } from "../components/Sparkline";
import { insideTauri } from "../lib/api";
import { formatDateTime, formatDuration } from "../lib/format";
import { MAX_UPLOAD_BYTES, summaryFromMeta } from "../lib/observation";
import { decodeSpectra, meanSpectrum } from "../lib/spectra";
import { supabase } from "../lib/supabase";
import { useNav } from "../nav";
import { existingIds } from "../records/api";
import {
  observeClearUploaded,
  observeDeleteLocal,
  observeListLocal,
  observeReadSpectra,
  type LocalList,
  type LocalObservation,
} from "./api";
import { initRecorder, useRecorder } from "./recorder";
import { appUploadDeps, sendObservation } from "./upload";

type Note = { kind: "ok" | "error"; text: string };

/** False in a local-only build: there is nothing to upload to. */
const remote = supabase !== null;

function Badges({ observation }: { observation: LocalObservation }) {
  return (
    <span className="chips">
      {remote && (observation.sync ? <span className="chip sent">Uploaded</span> : <span className="chip">Local</span>)}
      {observation.meta.interrupted && <span className="chip warn">Interrupted</span>}
    </span>
  );
}

export function LocalPage() {
  const auth = useAuth();
  const nav = useNav();
  const recorder = useRecorder();
  const [list, setList] = useState<LocalList | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [spectra, setSpectra] = useState<SpectraState>({ status: "idle" });
  const [sending, setSending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const reload = useCallback(async () => {
    try {
      setList(await observeListLocal());
      setFailure(null);
    } catch (error) {
      setFailure(`Could not read observations: ${describeError(error)}`);
    }
  }, []);

  // The list is reloaded after every finished recording.
  useEffect(() => {
    if (!insideTauri()) {
      setFailure("This page runs inside the desktop app. Start it with `pnpm app:dev`.");
      return;
    }
    void initRecorder();
    void reload();
  }, [reload, recorder.finishedCount]);

  // If an observation marked as uploaded was deleted on the server, the local mark is cleared.
  const signedIn = auth.status === "signedIn";
  useEffect(() => {
    if (!signedIn || !supabase || !list) return;
    const client = supabase;
    const marked = list.observations.filter((observation) => observation.sync).map((observation) => observation.meta.id);
    if (marked.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const found = await existingIds(client, marked);
        const missing = marked.filter((id) => !found.has(id));
        if (cancelled || missing.length === 0) return;
        await Promise.all(missing.map((id) => observeClearUploaded(id)));
        if (!cancelled) await reload();
      } catch {
        // If the server cannot be reached, the marks stay as they are.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signedIn, list, reload]);

  const selected = list?.observations.find((observation) => observation.meta.id === selectedId) ?? null;
  const selectedChannels = selected?.meta.format.channels ?? null;

  useEffect(() => {
    setConfirmingDelete(false);
    setNote(null);
    if (!selectedId || selectedChannels === null) {
      setSpectra({ status: "idle" });
      return;
    }
    let cancelled = false;
    setSpectra({ status: "loading" });
    observeReadSpectra(selectedId)
      .then((bytes) => {
        if (!cancelled) setSpectra({ status: "ready", mean: meanSpectrum(decodeSpectra(bytes, selectedChannels)) });
      })
      .catch((error: unknown) => {
        if (!cancelled) setSpectra({ status: "error", message: describeError(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedChannels]);

  const send = async () => {
    if (!selected || auth.status !== "signedIn" || !supabase) return;
    setSending(true);
    setNote(null);
    const result = await sendObservation(appUploadDeps(supabase), selected.meta, auth.userId, new Date());
    setSending(false);
    if (result.ok) {
      setNote({
        kind: "ok",
        text: result.already
          ? "This observation was already on the server; it is now marked as uploaded."
          : "Uploaded. It now appears in the shared records.",
      });
      await reload();
    } else {
      setNote({ kind: "error", text: `Upload failed: ${result.message}` });
    }
  };

  const remove = async () => {
    if (!selected) return;
    try {
      await observeDeleteLocal(selected.meta.id);
      setSelectedId(null);
      await reload();
    } catch (error) {
      setNote({ kind: "error", text: `Could not delete: ${describeError(error)}` });
      setConfirmingDelete(false);
    }
  };

  const tooLarge = selected !== null && selected.sizeBytes > MAX_UPLOAD_BYTES;
  let sendBlocked: string | null = null;
  if (auth.status !== "signedIn") sendBlocked = "Sign in to upload.";
  else if (tooLarge) sendBlocked = "The file is over the 50 MB limit and cannot be uploaded.";

  return (
    <div className="tool">
      <header className="tool-head">
        <h1>Saved observations</h1>
        <p className="lead">
          {remote
            ? "Every observation is saved on this computer first and is available here without a connection. Upload it to add it to the team's shared records."
            : "Observations are saved on this computer. This build has no remote database, so nothing leaves this machine."}
        </p>
      </header>

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      {list && list.unreadable.length > 0 && (
        <p className="banner" role="status">
          {list.unreadable.length} observation folder(s) could not be read and are not listed: <code>{list.unreadable.join(", ")}</code>
        </p>
      )}

      {list && list.observations.length === 0 && (
        <section className="panel empty">
          <p>No observations on this computer yet.</p>
          <button type="button" className="btn primary" onClick={() => nav("observe")}>
            Go to live observation
          </button>
        </section>
      )}

      {list && list.observations.length > 0 && (
        <div className="split">
          <ul className="obs-list" aria-label="Saved observations">
            {list.observations.map((observation) => {
              const { meta } = observation;
              return (
                <li key={meta.id}>
                  <button
                    type="button"
                    className="obs-row"
                    aria-current={meta.id === selectedId ? "true" : undefined}
                    onClick={() => setSelectedId(meta.id)}
                  >
                    <Sparkline values={meta.preview} />
                    <span className="obs-text">
                      <span className="obs-title">{displayName(meta)}</span>
                      <span className="obs-sub">
                        {formatDateTime(meta.startedAt)}, {formatDuration(meta.spectrumCount * meta.format.integrationS)}
                      </span>
                    </span>
                    <Badges observation={observation} />
                  </button>
                </li>
              );
            })}
          </ul>

          {selected ? (
            <ObservationDetail
              summary={summaryFromMeta(selected.meta)}
              spectra={spectra}
              badges={<Badges observation={selected} />}
              facts={
                remote && selected.sync ? [{ label: "Uploaded", value: formatDateTime(selected.sync.uploadedAt) }] : undefined
              }
            >
              {selected.meta.interrupted && (
                <p className="banner" role="note">
                  This recording was not closed cleanly (the app quit while recording). The spectra already on disk
                  were recovered; the last partial spectrum was dropped.
                </p>
              )}
              {note && (
                <p className={`banner ${note.kind === "error" ? "error" : "ok"}`} role={note.kind === "error" ? "alert" : "status"}>
                  {note.text}
                </p>
              )}
              {confirmingDelete ? (
                <div className="banner" role="alertdialog" aria-label="Confirm deletion">
                  <p>
                    This observation will be deleted from this computer.{" "}
                    {selected.sync
                      ? "The copy on the server stays."
                      : remote
                        ? "It was never uploaded, so it cannot be recovered."
                        : "This cannot be undone."}
                  </p>
                  <div className="actions">
                    <button type="button" className="btn danger" onClick={remove}>
                      Delete
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirmingDelete(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="actions">
                  {remote && !selected.sync && (
                    <button type="button" className="btn primary" onClick={send} disabled={sending || sendBlocked !== null}>
                      {sending ? "Uploading…" : "Upload"}
                    </button>
                  )}
                  <button type="button" className="btn" onClick={() => setConfirmingDelete(true)} disabled={sending}>
                    Delete
                  </button>
                  {remote && !selected.sync && sendBlocked && (
                    <span className="muted">
                      {sendBlocked}{" "}
                      {auth.status === "signedOut" && (
                        <button type="button" className="link" onClick={() => nav("account")}>
                          Sign in
                        </button>
                      )}
                    </span>
                  )}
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
