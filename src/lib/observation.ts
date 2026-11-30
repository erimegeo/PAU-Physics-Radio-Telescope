/**
 * Observation types. Field names match `rt-core::observation` exactly (`meta.json`);
 * `ObservationRow` holds the columns of the `observations` table on the server.
 */

export type Unit = "raw" | "kelvin";
export type SourceKind = "synthetic" | "sdr" | "file";
export type MountMode = "fixed" | "tracking";
export type TargetFrame = "equatorial" | "galactic";

export type SpectrumFormat = {
  centerFrequencyHz: number;
  sampleRateHz: number;
  channels: number;
  integrationS: number;
  unit: Unit;
};

export type Site = { latitudeDeg: number; longitudeDeg: number; heightM: number };
export type TargetCoordinate = { frame: TargetFrame; lonDeg: number; latDeg: number };
export type Pointing = { mode: MountMode; azimuthDeg: number; elevationDeg: number; target: TargetCoordinate | null };
export type Hardware = { dish: string; feed: string; lna: string; sdr: string; gain: string };

export type HiComponent = { amplitudeK: number; offsetHz: number; fwhmHz: number };
export type SyntheticParams = {
  centerFrequencyHz: number;
  sampleRateHz: number;
  channels: number;
  integrationS: number;
  systemTemperatureK: number;
  components: HiComponent[];
  seed: number;
};

export type ObservationSetup = {
  targetName: string;
  notes: string;
  site: Site;
  pointing: Pointing;
  hardware: Hardware;
  deviceName: string;
};

export type ObservationMeta = {
  schemaVersion: number;
  id: string;
  startedAt: string;
  endedAt: string;
  targetName: string;
  notes: string;
  site: Site;
  pointing: Pointing;
  format: SpectrumFormat;
  spectrumCount: number;
  source: SourceKind;
  synthetic: SyntheticParams | null;
  hardware: Hardware;
  deviceName: string;
  appVersion: string;
  spectraFile: string;
  spectraSha256: string;
  preview: number[];
  interrupted: boolean;
};

/** Local marker showing that the observation has been uploaded (`sync.json`). */
export type SyncState = { uploadedAt: string; ownerId: string };

/** Row inserted into the `observations` table. `created_at` is set by the server. */
export type ObservationRow = {
  id: string;
  created_by: string;
  started_at: string;
  ended_at: string;
  target_name: string;
  notes: string;
  site_latitude_deg: number;
  site_longitude_deg: number;
  site_height_m: number;
  mount_mode: MountMode;
  azimuth_deg: number;
  elevation_deg: number;
  target_frame: TargetFrame | null;
  target_lon_deg: number | null;
  target_lat_deg: number | null;
  center_frequency_hz: number;
  sample_rate_hz: number;
  channel_count: number;
  spectrum_count: number;
  integration_s: number;
  unit: Unit;
  source: SourceKind;
  source_params: SyntheticParams | null;
  hardware: Hardware;
  device_name: string;
  app_version: string;
  interrupted: boolean;
  spectra_path: string;
  spectra_sha256: string;
  spectra_bytes: number;
  preview: number[];
};

/** Common summary shown on screen for both local and server observations. */
export type ObservationSummary = {
  id: string;
  startedAt: string;
  endedAt: string;
  targetName: string;
  notes: string;
  site: Site;
  pointing: Pointing;
  format: SpectrumFormat;
  spectrumCount: number;
  source: SourceKind;
  hardware: Hardware;
  deviceName: string;
  appVersion: string;
  interrupted: boolean;
  sha256: string;
  bytes: number;
  preview: number[];
};

export const SPECTRA_FILE = "spectra.f32le";
export const SPECTRA_BUCKET = "spectra";

/** Largest file that can be uploaded to the server, in bytes: the limit of the `spectra` bucket set in the schema (50 MiB). */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Path of the spectrum file in the bucket. Same rule as the check on the server. */
export function spectraPath(userId: string, observationId: string): string {
  return `${userId}/${observationId}/${SPECTRA_FILE}`;
}

export function spectraBytes(meta: Pick<ObservationMeta, "spectrumCount" | "format">): number {
  return meta.spectrumCount * meta.format.channels * 4;
}

export function toRow(meta: ObservationMeta, userId: string): ObservationRow {
  const target = meta.pointing.target;
  return {
    id: meta.id,
    created_by: userId,
    started_at: meta.startedAt,
    ended_at: meta.endedAt,
    target_name: meta.targetName,
    notes: meta.notes,
    site_latitude_deg: meta.site.latitudeDeg,
    site_longitude_deg: meta.site.longitudeDeg,
    site_height_m: meta.site.heightM,
    mount_mode: meta.pointing.mode,
    azimuth_deg: meta.pointing.azimuthDeg,
    elevation_deg: meta.pointing.elevationDeg,
    target_frame: target ? target.frame : null,
    target_lon_deg: target ? target.lonDeg : null,
    target_lat_deg: target ? target.latDeg : null,
    center_frequency_hz: meta.format.centerFrequencyHz,
    sample_rate_hz: meta.format.sampleRateHz,
    channel_count: meta.format.channels,
    spectrum_count: meta.spectrumCount,
    integration_s: meta.format.integrationS,
    unit: meta.format.unit,
    source: meta.source,
    source_params: meta.synthetic,
    hardware: meta.hardware,
    device_name: meta.deviceName,
    app_version: meta.appVersion,
    interrupted: meta.interrupted,
    spectra_path: spectraPath(userId, meta.id),
    spectra_sha256: meta.spectraSha256,
    spectra_bytes: spectraBytes(meta),
    preview: meta.preview,
  };
}

export function summaryFromMeta(meta: ObservationMeta): ObservationSummary {
  return {
    id: meta.id,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    targetName: meta.targetName,
    notes: meta.notes,
    site: meta.site,
    pointing: meta.pointing,
    format: meta.format,
    spectrumCount: meta.spectrumCount,
    source: meta.source,
    hardware: meta.hardware,
    deviceName: meta.deviceName,
    appVersion: meta.appVersion,
    interrupted: meta.interrupted,
    sha256: meta.spectraSha256,
    bytes: spectraBytes(meta),
    preview: meta.preview,
  };
}

/** The server sends NaN and infinity inside `real[]` as text; only finite numbers go into the plot. */
function cleanPreview(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  const numbers: number[] = [];
  for (const value of values) {
    const number = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value) : Number.NaN;
    if (Number.isFinite(number)) numbers.push(number);
  }
  return numbers;
}

function cleanHardware(value: unknown): Hardware {
  const source = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const text = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  return { dish: text("dish"), feed: text("feed"), lna: text("lna"), sdr: text("sdr"), gain: text("gain") };
}

export function fromRow(row: ObservationRow): ObservationSummary {
  const hasTarget = row.target_frame !== null && row.target_lon_deg !== null && row.target_lat_deg !== null;
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    targetName: row.target_name,
    notes: row.notes,
    site: { latitudeDeg: row.site_latitude_deg, longitudeDeg: row.site_longitude_deg, heightM: row.site_height_m },
    pointing: {
      mode: row.mount_mode,
      azimuthDeg: row.azimuth_deg,
      elevationDeg: row.elevation_deg,
      target: hasTarget
        ? { frame: row.target_frame as TargetFrame, lonDeg: row.target_lon_deg as number, latDeg: row.target_lat_deg as number }
        : null,
    },
    format: {
      centerFrequencyHz: row.center_frequency_hz,
      sampleRateHz: row.sample_rate_hz,
      channels: row.channel_count,
      integrationS: row.integration_s,
      unit: row.unit,
    },
    spectrumCount: row.spectrum_count,
    source: row.source,
    hardware: cleanHardware(row.hardware),
    deviceName: row.device_name,
    appVersion: row.app_version,
    interrupted: row.interrupted,
    sha256: row.spectra_sha256,
    bytes: Number(row.spectra_bytes),
    preview: cleanPreview(row.preview),
  };
}
