/**
 * Observation types. Field names are identical to `rt-core::observation` (`meta.json`);
 * `ObservationRow` mirrors the columns of the `observations` table on the server.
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
export type Hardware = {
  dish: string;
  dishDiameterM: number;
  fOverD: number;
  surfaceRmsMm: number;
  apertureEfficiency: number;
  mainBeamEfficiency: number;
  feed: string;
  lna: string;
  sdr: string;
  gain: string;
};

/** Interference summary of a recording (local only). */
export type RfiSummary = { flaggedFraction: number; bursts: number; lastBurstS: number | null; steadyLinesHz: number[] };

/** Rest frequency of the HI line [Hz]; `rt-core::constants::HI_REST_HZ`. */
export const HI_REST_HZ = 1_420_405_751.768;

/** Dish diameter assumed when a record has none [m]; `rt-core::observation::DEFAULT_DISH_DIAMETER_M`. */
export const DEFAULT_DISH_DIAMETER_M = 4;
/** Dish defaults for records without them; `rt-core::observation::DEFAULT_*`. */
export const DEFAULT_F_OVER_D = 0.4;
export const DEFAULT_SURFACE_RMS_MM = 8;
export const DEFAULT_APERTURE_EFFICIENCY = 0.55;
export const DEFAULT_MAIN_BEAM_EFFICIENCY = 0.7;

export type HiComponent = { amplitudeK: number; offsetHz: number; fwhmHz: number };
/** Injected interference of the synthetic source; powers are multiples of the channel noise power. */
export type RfiInjection = {
  /** Carrier offset from the center frequency [Hz]; `null` for no carrier. */
  carrierOffsetHz: number | null;
  carrierK: number;
  burstsPerMinute: number;
  burstDurationS: number;
  burstWidthHz: number;
  burstK: number;
};
/** HI sky of an installed data pack; the synthetic source then ignores `components`. */
export type PackSky = { name: string; version: number; sha256: string; eta: number };
export type SyntheticParams = {
  centerFrequencyHz: number;
  sampleRateHz: number;
  channels: number;
  integrationS: number;
  systemTemperatureK: number;
  components: HiComponent[];
  seed: number;
  /** `null` or absent leaves the spectra clean. */
  rfi?: RfiInjection | null;
  /** Absent or `null` uses the built-in components. */
  sky?: PackSky | null;
};

export type ObservationSetup = {
  targetName: string;
  notes: string;
  site: Site;
  pointing: Pointing;
  hardware: Hardware;
  deviceName: string;
  /** Off-source reference recording (stored in `meta.reference`, local only). Absent means `false`. */
  reference?: boolean;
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
  /** Local-only fields (absent in files written before schema 2 and never uploaded). */
  restFrequencyHz?: number | null;
  maxHold?: number[] | null;
  rfi?: RfiSummary | null;
  reference?: boolean;
};

/** Invalidation of an uploaded observation; the data stay in place. `at` is ISO 8601, `by` a user UUID. */
export type Invalidation = { at: string; by: string; reason: string };

/**
 * Local upload mark (`sync.json`): upload record plus the cloud invalidation, if any. `server` is the
 * origin of the server holding the upload; a mark without it refers to the configured server.
 */
export type SyncState = { uploadedAt: string; ownerId: string; invalidation?: Invalidation | null; server?: string | null };

/** A mark written for another server than `server` (the configured origin) does not describe this server. */
export function markForServer(sync: SyncState | null, server: string | null): SyncState | null {
  if (sync === null) return null;
  return sync.server == null || sync.server === server ? sync : null;
}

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

/** Display summary common to local and shared observations. */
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
  /** HI sky of the data pack a synthetic recording was made from, from `source_params.sky`. */
  sky?: PackSky | null;
};

/** `schemaVersion` of `meta.json` written by this build (`rt-core::observation::SCHEMA_VERSION`). */
export const META_SCHEMA_VERSION = 2;

export const SPECTRA_FILE = "spectra.f32le";
export const SPECTRA_BUCKET = "spectra";

/** Maximum size of an uploaded spectrum file [bytes] (50 MiB, the `spectra` bucket limit in the schema). */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Object path of the spectrum file in the bucket; must agree with the path rule enforced by the server. */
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
    sky: meta.synthetic?.sky ?? null,
  };
}

/**
 * How the app names the source of a recording everywhere: "Synthetic · <pack name> sky" for a synthetic
 * recording made from a data pack's sky, otherwise "Synthetic", "SDR" or "File".
 */
export function sourceLabel(source: SourceKind, sky?: { name: string } | null): string {
  if (source === "synthetic") return sky ? `Synthetic · ${sky.name} sky` : "Synthetic";
  return source === "sdr" ? "SDR" : "File";
}

/** NaN and ±Infinity arrive from `real[]` columns as strings; only finite values reach the plot. */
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
  const diameter = source.dishDiameterM;
  const dishDiameterM = typeof diameter === "number" && diameter >= 0.3 && diameter <= 100 ? diameter : DEFAULT_DISH_DIAMETER_M;
  const inRange = (key: string, ok: (v: number) => boolean, fallback: number) => {
    const v = source[key];
    return typeof v === "number" && Number.isFinite(v) && ok(v) ? v : fallback;
  };
  const efficiency = (v: number) => v > 0 && v <= 1;
  return {
    dish: text("dish"),
    dishDiameterM,
    fOverD: inRange("fOverD", (v) => v >= 0.2 && v <= 1, DEFAULT_F_OVER_D),
    surfaceRmsMm: inRange("surfaceRmsMm", (v) => v >= 0, DEFAULT_SURFACE_RMS_MM),
    apertureEfficiency: inRange("apertureEfficiency", efficiency, DEFAULT_APERTURE_EFFICIENCY),
    mainBeamEfficiency: inRange("mainBeamEfficiency", efficiency, DEFAULT_MAIN_BEAM_EFFICIENCY),
    feed: text("feed"),
    lna: text("lna"),
    sdr: text("sdr"),
    gain: text("gain"),
  };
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
    sky: row.source_params?.sky ?? null,
  };
}

/** Full metadata of a server row, as the local `meta.json` would hold it. Inverse of `toRow`. */
export function metaFromRow(row: ObservationRow): ObservationMeta {
  const summary = fromRow(row);
  return {
    schemaVersion: META_SCHEMA_VERSION,
    id: summary.id,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    targetName: summary.targetName,
    notes: summary.notes,
    site: summary.site,
    pointing: summary.pointing,
    format: summary.format,
    spectrumCount: summary.spectrumCount,
    source: summary.source,
    synthetic: row.source_params ?? null,
    hardware: summary.hardware,
    deviceName: summary.deviceName,
    appVersion: summary.appVersion,
    spectraFile: SPECTRA_FILE,
    spectraSha256: summary.sha256,
    preview: summary.preview,
    interrupted: summary.interrupted,
  };
}
