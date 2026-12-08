/** Detail view of one observation (plot, metadata, page actions), shown beside the Dashboard list. */

import type { ReactNode } from "react";
import { formatBytes, formatDateTime, formatDuration, formatNumber } from "../lib/format";
import { sourceLabel, type ObservationSummary } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import { SpectrumPlot } from "./SpectrumPlot";

/** Loading state of the full-resolution spectrum; the preview is drawn until it arrives. */
export type SpectraState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; mean: Float32Array }
  /** File above the automatic download limit; fetched on request. */
  | { status: "deferred" }
  | { status: "error"; message: string };

type Fact = { label: string; value: ReactNode };

type Props = {
  summary: ObservationSummary;
  spectra: SpectraState;
  /** Fetches the file in the `deferred` state. */
  onLoad?: () => void;
  badges?: ReactNode;
  /** The installed record of the data pack the recording's sky came from, for its attribution. */
  skyPack?: InstalledPack | null;
  /** Page-specific metadata rows (uploader, upload time). */
  facts?: Fact[];
  /** Shows a close button in the header. */
  onClose?: () => void;
  children?: ReactNode;
};

const HARDWARE_LABELS = { dish: "dish", feed: "feed", lna: "LNA", sdr: "SDR", gain: "gain" } as const;

export function displayName(summary: Pick<ObservationSummary, "targetName">): string {
  return summary.targetName.trim() || "Untitled observation";
}

function degrees(value: number, digits: number): string {
  return `${formatNumber(value, digits)}°`;
}

function buildFacts(summary: ObservationSummary, skyPack: InstalledPack | null): Fact[] {
  const { format, site, pointing } = summary;
  const total = summary.spectrumCount * format.integrationS;
  const widthKhz = format.sampleRateHz / format.channels / 1e3;
  const hardware = (Object.keys(HARDWARE_LABELS) as (keyof typeof HARDWARE_LABELS)[])
    .filter((key) => summary.hardware[key].trim() !== "")
    .map((key) => `${HARDWARE_LABELS[key]}: ${summary.hardware[key]}`);

  const facts: Fact[] = [
    {
      label: "Start",
      value: `${formatDateTime(summary.startedAt)} (UTC ${formatDateTime(summary.startedAt, "UTC").slice(-5)})`,
    },
    {
      label: "Total integration",
      value: `${formatDuration(total)}: ${summary.spectrumCount} spectra × ${formatNumber(format.integrationS, format.integrationS < 1 ? 1 : 0)} s`,
    },
    { label: "Centre frequency", value: `${formatNumber(format.centerFrequencyHz / 1e6, 3)} MHz` },
    {
      label: "Bandwidth and channels",
      value: `${formatNumber(format.sampleRateHz / 1e6, 2)} MHz, ${format.channels} channels (${formatNumber(widthKhz, 3)} kHz)`,
    },
    {
      label: "Pointing",
      value:
        pointing.mode === "tracking" && pointing.target
          ? `Tracking: ${pointing.target.frame === "galactic" ? "l" : "α"} ${degrees(pointing.target.lonDeg, 2)}, ${pointing.target.frame === "galactic" ? "b" : "δ"} ${degrees(pointing.target.latDeg, 2)}`
          : `Fixed: azimuth ${degrees(pointing.azimuthDeg, 1)}, elevation ${degrees(pointing.elevationDeg, 1)}`,
    },
    {
      label: "Site",
      value: `${degrees(Math.abs(site.latitudeDeg), 2)} ${site.latitudeDeg >= 0 ? "N" : "S"}, ${degrees(Math.abs(site.longitudeDeg), 2)} ${site.longitudeDeg >= 0 ? "E" : "W"}, ${formatNumber(site.heightM, 0)} m`,
    },
    {
      label: "Source",
      value: `${sourceLabel(summary.source, summary.sky)}${summary.source === "synthetic" ? " (not a real measurement)" : ""}`,
    },
  ];
  if (summary.source === "synthetic" && summary.sky) {
    const { name, version, sha256, eta } = summary.sky;
    facts.push({
      label: "Sky model",
      value: (
        <>
          {name} v{version}, SHA-256 <code>{sha256.slice(0, 12)}</code>, η = {formatNumber(eta, 2)}
        </>
      ),
    });
    // The pack may be gone from this computer or not the same file.
    if (skyPack && skyPack.sha256 === sha256) facts.push({ label: "Sky attribution", value: skyPack.header.source.attribution });
  }
  if (summary.deviceName) facts.push({ label: "Device", value: summary.deviceName });
  if (hardware.length > 0) facts.push({ label: "Hardware", value: hardware.join(", ") });
  facts.push({
    label: "File",
    value: (
      <>
        {formatBytes(summary.bytes)}, SHA-256 <code>{summary.sha256.slice(0, 12)}</code>
      </>
    ),
  });
  return facts;
}

export function ObservationDetail({ summary, spectra, onLoad, badges, skyPack = null, facts = [], onClose, children }: Props) {
  const full = spectra.status === "ready";
  const values = full ? spectra.mean : summary.preview;
  const axis = {
    centerFrequencyHz: summary.format.centerFrequencyHz,
    sampleRateHz: summary.format.sampleRateHz,
    channels: summary.format.channels,
  };

  return (
    <section className="panel detail" aria-labelledby="detail-title">
      <div className="detail-head">
        <h2 id="detail-title">{displayName(summary)}</h2>
        {badges}
        {onClose && (
          <button type="button" className="btn close" onClick={onClose}>
            Close
          </button>
        )}
      </div>

      <SpectrumPlot
        axis={axis}
        unit={summary.format.unit}
        series={[{ label: "Average spectrum", values, tone: "primary" }]}
        description={`${displayName(summary)}: average of ${summary.spectrumCount} spectra.`}
      />
      <p className="muted" role="status">
        {full && `Average spectrum at full resolution: ${summary.format.channels} channels.`}
        {spectra.status === "loading" && `Preview (${summary.preview.length} points). Loading full resolution…`}
        {spectra.status === "idle" && `Preview (${summary.preview.length} points).`}
        {spectra.status === "deferred" && (
          <>
            Preview ({summary.preview.length} points). The file is {formatBytes(summary.bytes)};{" "}
            <button type="button" className="link" onClick={onLoad}>
              download it
            </button>{" "}
            for full resolution
            .
          </>
        )}
        {spectra.status === "error" &&
          `Preview (${summary.preview.length} points). Full resolution could not be loaded: ${spectra.message}`}
      </p>

      <dl className="facts">
        {[...facts, ...buildFacts(summary, skyPack)].map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>

      {summary.notes.trim() !== "" && (
        <div className="notes">
          <h3>Notes</h3>
          <p>{summary.notes}</p>
        </div>
      )}

      {children}
    </section>
  );
}
