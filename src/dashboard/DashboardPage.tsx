/**
 * Home page: one list of the observations on this computer and on the server, keyed by observation
 * id, with the banner for observations not yet uploaded, shortcuts, the team and the detail of the
 * selected observation. A local-only build shows the shortcuts and the local observations only.
 */

import { useEffect, useMemo, useState } from "react";
import { useAuth, type AuthState } from "../auth/session";
import { insideTauri } from "../lib/api";
import { supabase } from "../lib/supabase";
import { useLibrary } from "../library/useLibrary";
import { useNav } from "../nav";
import { useRecorder } from "../observe/recorder";
import type { TeamMember } from "../records/api";
import { DetailPanel } from "./DetailPanel";
import { ObservationList } from "./ObservationList";
import { bannerOf, bannerText, forBuild, uploadSummaryText, type Banner, type Viewer } from "./view";

type Note = { kind: "ok" | "error"; text: string };
type Progress = { done: number; total: number };

const remoteBuild = supabase !== null;

function UnsyncedBanner({
  banner,
  session,
  progress,
  onUploadAll,
  onSignIn,
}: {
  banner: Banner;
  /** No action is offered while the session is still being restored. */
  session: AuthState["status"];
  progress: Progress | null;
  onUploadAll: () => void;
  onSignIn: () => void;
}) {
  return (
    <div className="banner unsynced" role="status">
      <p>{bannerText(banner)}</p>
      {session === "signedIn" && (
        <button type="button" className="btn primary" onClick={onUploadAll} disabled={progress !== null || banner.uploadable === 0}>
          {progress ? `Uploading ${progress.done} of ${progress.total}…` : "Upload all"}
        </button>
      )}
      {session === "signedOut" && (
        <button type="button" className="link" onClick={onSignIn}>
          Sign in to upload
        </button>
      )}
    </div>
  );
}

function Shortcuts({ recording, onOpen }: { recording: boolean; onOpen: (toolId: string) => void }) {
  return (
    <nav className="shortcuts" aria-label="Shortcuts">
      <button type="button" className="shortcut" onClick={() => onOpen("observe")}>
        <span className="shortcut-title">{recording ? "Live observation" : "Start live observation"}</span>
        <span className="shortcut-sub">
          {recording ? (
            <>
              <span className="live-dot" aria-hidden="true" />
              Recording
            </>
          ) : (
            "Spectrum capture and live plot"
          )}
        </span>
      </button>
      <button type="button" className="shortcut" onClick={() => onOpen("processing")}>
        <span className="shortcut-title">Data processing</span>
        <span className="shortcut-sub">Calibration and analysis of recorded observations</span>
      </button>
      <button type="button" className="shortcut" onClick={() => onOpen("dish")}>
        <span className="shortcut-title">Dish geometry</span>
        <span className="shortcut-sub">Focus, rib profile and cutting table</span>
      </button>
    </nav>
  );
}

function TeamPanel({ team }: { team: TeamMember[] }) {
  return (
    <section className="panel team" aria-labelledby="team-title">
      <h2 id="team-title">Team</h2>
      <ul className="team-list">
        {team.map((member) => (
          <li key={member.id}>
            <span className="team-name">{member.fullName}</span>
            <span className="team-role">{member.role}</span>
            <span className="team-count">{member.validObservations}</span>
          </li>
        ))}
      </ul>
      <p className="field-hint">Observations on the server per member; invalid ones are not counted.</p>
    </section>
  );
}

export function DashboardPage() {
  const auth = useAuth();
  const nav = useNav();
  const recorder = useRecorder();
  const library = useLibrary();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<Progress | null>(null);
  const [uploadNote, setUploadNote] = useState<Note | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const viewer: Viewer = {
    remoteBuild,
    userId: auth.status === "signedIn" ? auth.userId : null,
    role: auth.status === "signedIn" ? auth.role : null,
  };
  const { team, refresh } = library;
  const entries = useMemo(() => (library.entries ? forBuild(library.entries, remoteBuild) : null), [library.entries]);
  const selected = entries?.find((entry) => entry.id === selectedId) ?? null;
  const banner = bannerOf(entries, remoteBuild);

  // A recording that just finished appears in the list.
  useEffect(() => {
    if (recorder.finishedCount > 0) void refresh();
  }, [recorder.finishedCount, refresh]);

  // An observation that left the list (local copy of a local-only entry deleted) closes its panel.
  useEffect(() => {
    if (entries && selectedId && !entries.some((entry) => entry.id === selectedId)) setSelectedId(null);
  }, [entries, selectedId]);

  const transfer = async (id: string, action: "upload" | "download") => {
    setRowErrors((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    const message = action === "upload" ? await library.upload(id) : await library.download(id);
    if (message) {
      setRowErrors((current) => ({ ...current, [id]: `${action === "upload" ? "Upload" : "Download"} failed: ${message}` }));
    }
  };

  const uploadAll = async () => {
    setUploadNote(null);
    setProgress({ done: 0, total: banner?.uploadable ?? 0 });
    const result = await library.uploadAll((done, total) => setProgress({ done, total }));
    setProgress(null);
    if (typeof result === "string") setUploadNote({ kind: "error", text: `Upload failed: ${result}` });
    else setUploadNote({ kind: result.failed > 0 ? "error" : "ok", text: uploadSummaryText(result) });
  };

  const loadMore = async () => {
    setLoadingMore(true);
    await library.loadMore();
    setLoadingMore(false);
  };

  const outsideApp = !insideTauri();
  const aside = selected ? (
    <DetailPanel
      key={selected.id}
      entry={selected}
      viewer={viewer}
      busy={library.busyIds.has(selected.id)}
      onClose={() => setSelectedId(null)}
      refresh={refresh}
      queue={library.run}
    />
  ) : team ? (
    <TeamPanel team={team} />
  ) : null;

  return (
    <div className="tool dashboard">
      <header className="tool-head">
        <h1>Dashboard</h1>
        <p className="lead">
          {remoteBuild
            ? "Observations on this computer and on the server, newest first."
            : "Observations on this computer, newest first. This build has no remote database."}
        </p>
      </header>

      {library.cloudNotice && (
        <p className="banner" role="status">
          {library.cloudNotice}
        </p>
      )}

      {outsideApp && (
        <p className="banner error" role="alert">
          This page runs inside the desktop app. Start it with <code>pnpm app:dev</code>.
        </p>
      )}
      {!outsideApp && library.error && (
        <p className="banner error" role="alert">
          Could not refresh the list: {library.error}
        </p>
      )}

      {banner && (
        <UnsyncedBanner
          banner={banner}
          session={auth.status}
          progress={progress}
          onUploadAll={() => void uploadAll()}
          onSignIn={() => nav("account")}
        />
      )}
      {library.unreadable.length > 0 && (
        <div className="banner" role="status">
          {library.unreadable.map((id) => (
            <p key={id}>
              Observation folder <code>{id}</code> could not be read and is not listed.
            </p>
          ))}
        </div>
      )}
      {uploadNote && (
        <p className={`banner ${uploadNote.kind}`} role={uploadNote.kind === "error" ? "alert" : "status"}>
          {uploadNote.text}
        </p>
      )}

      <Shortcuts recording={recorder.recording !== null} onOpen={nav} />

      {remoteBuild && auth.status === "signedOut" && (
        <p className="banner" role="note">
          Sign in to see the team's observations.{" "}
          <button type="button" className="link" onClick={() => nav("account")}>
            Sign in
          </button>
        </p>
      )}

      <div className={`dash-grid${aside ? " with-aside" : ""}${selected ? " with-detail" : ""}`}>
        <section className="panel recent" aria-labelledby="recent-title">
          <h2 id="recent-title">Recent observations</h2>
          {entries === null && !outsideApp && !library.error && <p className="muted">Loading observations…</p>}
          {entries !== null && entries.length === 0 && (
            <p className="muted">No observations yet. Record one with Start live observation.</p>
          )}
          {entries !== null && entries.length > 0 && (
            <ObservationList
              entries={entries}
              viewer={viewer}
              busyIds={library.busyIds}
              selectedId={selectedId}
              errors={rowErrors}
              onSelect={setSelectedId}
              onAction={(id, action) => void transfer(id, action)}
            />
          )}
          {library.hasMore && (
            <button type="button" className="btn" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </section>
        {aside}
      </div>
    </div>
  );
}
