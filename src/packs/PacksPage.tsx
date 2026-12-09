/** Data packs: reference data such as the HI sky model, installed from the server or from a file. */

import { useEffect, useState } from "react";
import { insideTauri } from "../lib/api";
import { formatBytes, formatInput, formatNumber } from "../lib/format";
import { observeSettingsGet } from "../observe/api";
import type { PackHeader } from "./api";
import type { PackRow, PackStatus } from "./packs";
import { maxDishDiameterM, recommendRow } from "./suitability";
import { usePacksContext, type Packs } from "./usePacks";

const STATUS_TEXT: Record<PackStatus, string> = {
  upToDate: "Up to date",
  update: "Update available",
  serverOnly: "Not installed",
  localOnly: "Installed (not on the server)",
  differs: "Differs from the server",
};

const CC_BY = "CC BY 4.0";
const KIND_UNKNOWN = "This app version cannot use this kind of pack.";
const RECORDING_NOTE = "Packs cannot change during a recording.";
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const signed = (x: number, digits: number) => formatNumber(x, digits).replace("-", "\u2212");
/** Three significant digits without trailing zeros: 1 → "1", 0.125 → "0.125", 0.27 → "0.27". */
const angle = (x: number) => formatInput(Number(x.toPrecision(3)));

/** One line each for the sky grid and the velocity axis, from the pack header. */
export function resolutionLines(header: PackHeader): string[] {
  const { resolution: r, grid: g, velocity: v } = header ?? {};
  if (![r?.fwhmDeg, g?.dlDeg, g?.dbDeg, v?.v0Kms, v?.dvKms, v?.nv].every(finite)) return [];
  const last = v.v0Kms + (v.nv - 1) * v.dvKms;
  return [
    `${angle(r.fwhmDeg)}° FWHM, grid step ${angle(g.dlDeg)}° × ${angle(g.dbDeg)}°`,
    `Velocity ${signed(v.v0Kms, 1)} to ${signed(last, 1)} km/s in steps of ${formatNumber(v.dvKms, 2)} km/s`,
  ];
}

/** `recommendedFor`: the saved dish's diameter when this pack is the one recommended for it. */
function PackCard({ row, packs, recommendedFor }: { row: PackRow; packs: Packs; recommendedFor: number | null }) {
  const [confirming, setConfirming] = useState(false);
  const { installed, server } = row;
  const shown = installed?.header ?? server?.header ?? null;
  const license = installed?.header.source.license ?? server?.license ?? "";
  const attribution = installed?.header.source.attribution ?? server?.attribution ?? "";
  const working = packs.busy[row.name];
  const error = packs.errors[row.name];
  const note = packs.notes[row.name];
  const kind = installed?.kind ?? server?.kind;
  const known = kind === "hi-cube";
  const idle = packs.canInstall && !packs.recording && working === undefined;
  const canDownload = known && server !== null && row.status !== "upToDate" && row.status !== "localOnly";
  const lines = known && shown ? resolutionLines(shown) : [];
  // Rounded down: a dish of the rounded-up value would not be served.
  if (shown && lines.length > 0) lines.push(`Suitable for dishes up to ${formatNumber(Math.floor(maxDishDiameterM(shown) * 10) / 10, 1)} m`);
  const size = installed?.sizeBytes ?? server?.sizeBytes;

  return (
    <section className="panel pack" aria-label={row.name}>
      <header className="pack-head">
        <h2>{row.name}</h2>
        <span className={row.status === "update" ? "update-pill" : "pack-status"}>{STATUS_TEXT[row.status]}</span>
        {recommendedFor !== null && <span className="tag">Recommended for your {formatInput(recommendedFor)} m dish</span>}
      </header>
      <dl className="pack-facts">
        <dt>Kind</dt>
        <dd>{kind}</dd>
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
        {lines.length > 0 && (
          <>
            <dt>Resolution</dt>
            <dd>
              {lines.map((line) => (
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
      {attribution && <p className="field-hint">{attribution}</p>}
      {license === CC_BY && <p className="field-hint">Smoothed and resampled from the original survey; see the pack's source. Licence: creativecommons.org/licenses/by/4.0</p>}
      {!known && <p className="muted">{KIND_UNKNOWN}</p>}

      <div className="actions">
        {canDownload && (
          <button type="button" className="btn primary" disabled={!idle} onClick={() => void packs.install(row)}>
            {working ?? (row.status === "update" ? "Update" : row.status === "differs" ? "Reinstall" : "Install")}
          </button>
        )}
        {!canDownload && working && <span className="muted">{working}</span>}
        {/* Only once a percentage arrived: then the app has taken the download on and can stop it. */}
        {working?.endsWith(" %") && (
          <button type="button" className="btn" onClick={() => void packs.cancel(row.name)}>
            Cancel
          </button>
        )}
        {installed && !confirming && (
          <button type="button" className="btn" disabled={!idle} onClick={() => setConfirming(true)}>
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
      {note && (
        <p className="banner" role="status">
          {note}
        </p>
      )}
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** `diameterM`: the saved dish's diameter; `null` while it is read or outside the desktop app. */
export function PacksView({ packs, diameterM }: { packs: Packs; diameterM: number | null }) {
  const recommended = diameterM === null ? null : recommendRow(packs.rows, diameterM);
  const dish = `your ${formatInput(diameterM ?? 0)} m dish`;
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
      {packs.canInstall && packs.recording && (
        <p className="banner" role="note">
          {RECORDING_NOTE}
        </p>
      )}
      {recommended && !recommended.serves && (
        <p className="banner warn" role="note">
          No pack is fine enough for {dish}; {recommended.row.name} comes closest. With it the sky model is smoother than the
          sky the dish sees.
        </p>
      )}
      {recommended && !recommended.row.installed && (
        <p className="banner" role="note">
          The pack recommended for {dish}, {recommended.row.name}, is not installed.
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
        <button
          type="button"
          className="btn"
          disabled={!packs.canInstall || packs.recording || packs.importing}
          onClick={() => void packs.importFile()}
        >
          {packs.importing ? "Importing…" : "Import from file…"}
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
        packs.rows.map((row) => (
          <PackCard key={row.name} row={row} packs={packs} recommendedFor={recommended?.row === row ? diameterM : null} />
        ))
      )}
    </div>
  );
}

export function PacksPage() {
  const [diameterM, setDiameterM] = useState<number | null>(null);
  useEffect(() => {
    // Without the settings the page still lists the packs, only without a recommendation.
    if (insideTauri()) observeSettingsGet().then((settings) => setDiameterM(settings.hardware.dishDiameterM), () => undefined);
  }, []);
  return <PacksView packs={usePacksContext()} diameterM={diameterM} />;
}
