/** Data packs: reference data such as the HI sky model, installed from the server or from a file. */

import { useRef, useState } from "react";
import { formatBytes, formatNumber } from "../lib/format";
import type { PackHeader } from "./api";
import type { PackRow, PackStatus } from "./packs";
import { usePacksContext, type Packs } from "./usePacks";

const STATUS_TEXT: Record<PackStatus, string> = {
  upToDate: "Up to date",
  update: "Update available",
  serverOnly: "Not installed",
  localOnly: "Installed (not on the server)",
};

/** One line each for the sky grid and the velocity axis, from the pack header. */
export function resolutionLines(header: PackHeader): string[] {
  const { resolution: r, grid: g, velocity: v } = header;
  const last = v.v0Kms + (v.nv - 1) * v.dvKms;
  return [
    `Beam ${formatNumber(r.fwhmDeg, 1)}° FWHM, grid step ${formatNumber(g.dlDeg, 1)}° × ${formatNumber(g.dbDeg, 1)}°`,
    `Velocity ${formatNumber(v.v0Kms, 1)} to ${formatNumber(last, 1)} km/s in steps of ${formatNumber(v.dvKms, 2)} km/s`,
  ];
}

function PackCard({ row, packs }: { row: PackRow; packs: Packs }) {
  const [confirming, setConfirming] = useState(false);
  const { installed, server } = row;
  const shown = installed?.header ?? server?.header ?? null;
  const license = installed?.header.source.license ?? server?.license ?? "";
  const attribution = installed?.header.source.attribution ?? server?.attribution ?? "";
  const working = packs.busy[row.name];
  const error = packs.errors[row.name];
  const canDownload = server !== null && row.status !== "upToDate" && row.status !== "localOnly";
  const size = installed?.sizeBytes ?? server?.sizeBytes;

  return (
    <section className="panel pack" aria-label={row.name}>
      <header className="pack-head">
        <h2>{row.name}</h2>
        <span className={row.status === "update" ? "update-pill" : "pack-status"}>{STATUS_TEXT[row.status]}</span>
      </header>
      <dl className="pack-facts">
        <dt>Kind</dt>
        <dd>{installed?.kind ?? server?.kind}</dd>
        <dt>Installed</dt>
        <dd>{installed ? `version ${installed.version}` : "none"}</dd>
        <dt>On the server</dt>
        <dd>{server ? `version ${server.version}` : "none"}</dd>
        {size !== undefined && (
          <>
            <dt>Size</dt>
            <dd>{formatBytes(size)}</dd>
          </>
        )}
        {shown && (
          <>
            <dt>Resolution</dt>
            <dd>
              {resolutionLines(shown).map((line) => (
                <span key={line} className="pack-line">
                  {line}
                </span>
              ))}
            </dd>
          </>
        )}
        <dt>License</dt>
        <dd>{license}</dd>
      </dl>
      <p className="field-hint">{attribution}</p>

      <div className="actions">
        {canDownload && (
          <button type="button" className="btn primary" disabled={!packs.canInstall || working !== undefined} onClick={() => void packs.install(row)}>
            {working ?? (row.status === "update" ? "Update" : "Install")}
          </button>
        )}
        {!canDownload && working && <span className="muted">{working}</span>}
        {installed && !confirming && (
          <button type="button" className="btn" disabled={!packs.canInstall || working !== undefined} onClick={() => setConfirming(true)}>
            Remove
          </button>
        )}
        {installed && confirming && (
          <>
            <span className="muted">Remove {row.name} from this computer?</span>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setConfirming(false);
                void packs.remove(row.name);
              }}
            >
              Remove
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        )}
      </div>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function PacksView({ packs }: { packs: Packs }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="tool packs">
      <header className="tool-head">
        <h1>Data packs</h1>
        <p className="lead">Reference data such as the HI sky model. Packs are installed on this computer and stay available offline.</p>
      </header>

      {!packs.canInstall && (
        <p className="banner" role="note">
          Installing and removing packs needs the desktop app. Start it with <code>pnpm app:dev</code>.
        </p>
      )}
      {packs.serverError && (
        <p className="banner error" role="alert">
          Could not read the packs on the server: {packs.serverError}
        </p>
      )}
      {packs.localError && (
        <p className="banner error" role="alert">
          Could not read the installed packs: {packs.localError}
        </p>
      )}

      <div className="actions">
        <input
          ref={picker}
          type="file"
          accept=".rtpack"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void packs.importFile(file);
          }}
        />
        <button type="button" className="btn" disabled={!packs.canInstall} onClick={() => picker.current?.click()}>
          Import from file…
        </button>
      </div>
      {packs.importNote && (
        <p className={`banner ${packs.importNote.kind}`} role={packs.importNote.kind === "error" ? "alert" : "status"}>
          {packs.importNote.text}
        </p>
      )}

      {packs.rows.length === 0 ? (
        <p className="muted">No data packs yet.</p>
      ) : (
        packs.rows.map((row) => <PackCard key={row.name} row={row} packs={packs} />)
      )}
    </div>
  );
}

export function PacksPage() {
  return <PacksView packs={usePacksContext()} />;
}
