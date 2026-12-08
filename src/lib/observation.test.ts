import { describe, expect, it } from "vitest";
import {
  DEFAULT_APERTURE_EFFICIENCY,
  DEFAULT_F_OVER_D,
  DEFAULT_MAIN_BEAM_EFFICIENCY,
  DEFAULT_SURFACE_RMS_MM,
  fromRow,
  MAX_UPLOAD_BYTES, metaFromRow, sourceLabel,
  spectraBytes,
  spectraPath,
  summaryFromMeta,
  toRow,
} from "./observation";
import { sampleMeta } from "./observation.fixture";

const DISH_DEFAULTS = {
  fOverD: DEFAULT_F_OVER_D,
  surfaceRmsMm: DEFAULT_SURFACE_RMS_MM,
  apertureEfficiency: DEFAULT_APERTURE_EFFICIENCY,
  mainBeamEfficiency: DEFAULT_MAIN_BEAM_EFFICIENCY,
};
const USER = "11111111-1111-4111-8111-111111111111";

describe("toRow", () => {
  it("puts every field in the right column", () => {
    const meta = sampleMeta();
    expect(toRow(meta, USER)).toEqual({
      id: meta.id,
      created_by: USER,
      started_at: "2026-11-27T19:00:00Z",
      ended_at: "2026-11-27T19:00:03Z",
      target_name: "Cygnus, l = 80°",
      notes: "test",
      site_latitude_deg: 37.78,
      site_longitude_deg: 29.09,
      site_height_m: 350,
      mount_mode: "fixed",
      azimuth_deg: 180,
      elevation_deg: 45,
      target_frame: null,
      target_lon_deg: null,
      target_lat_deg: null,
      center_frequency_hz: 1_420_405_000,
      sample_rate_hz: 2_400_000,
      channel_count: 4,
      spectrum_count: 3,
      integration_s: 1,
      unit: "raw",
      source: "synthetic",
      source_params: meta.synthetic,
      hardware: meta.hardware,
      device_name: "lab-mac",
      app_version: "0.1.0",
      interrupted: false,
      spectra_path: `${USER}/${meta.id}/spectra.f32le`,
      spectra_sha256: "a".repeat(64),
      spectra_bytes: 48,
      preview: [150, 151, 152, 153],
    });
  });

  it("writes the target coordinate in tracking mode", () => {
    const meta = sampleMeta({
      pointing: { mode: "tracking", azimuthDeg: 10, elevationDeg: 60, target: { frame: "galactic", lonDeg: 80, latDeg: -1.5 } },
    });
    const row = toRow(meta, USER);
    expect(row.mount_mode).toBe("tracking");
    expect(row.target_frame).toBe("galactic");
    expect(row.target_lon_deg).toBe(80);
    expect(row.target_lat_deg).toBe(-1.5);
  });

  it("writes no parameters for a non-synthetic source", () => {
    expect(toRow(sampleMeta({ source: "sdr", synthetic: null }), USER).source_params).toBeNull();
  });
});

describe("fromRow", () => {
  it("is the inverse of toRow", () => {
    for (const meta of [
      sampleMeta(),
      sampleMeta({
        interrupted: true,
        pointing: { mode: "tracking", azimuthDeg: 10, elevationDeg: 60, target: { frame: "equatorial", lonDeg: 83.6, latDeg: 22 } },
      }),
    ]) {
      expect(fromRow(toRow(meta, USER))).toEqual(summaryFromMeta(meta));
    }
  });

  it("drops non-numeric values from the preview", () => {
    const row = { ...toRow(sampleMeta(), USER), preview: [1, "NaN", 2, null, "3.5"] as unknown as number[] };
    expect(fromRow(row).preview).toEqual([1, 2, 3.5]);
  });

  it("keeps valid dish specs and replaces out-of-range ones with the defaults", () => {
    const hardware = (value: object) => fromRow({ ...toRow(sampleMeta(), USER), hardware: value as never }).hardware;
    const valid = { fOverD: 0.3, surfaceRmsMm: 0, apertureEfficiency: 1, mainBeamEfficiency: 0.8 };
    expect(hardware(valid)).toMatchObject(valid);
    expect(hardware({ fOverD: 5, surfaceRmsMm: -3, apertureEfficiency: 2, mainBeamEfficiency: 0 })).toMatchObject(DISH_DEFAULTS);
    expect(hardware({ fOverD: "0.3", surfaceRmsMm: NaN, apertureEfficiency: null })).toMatchObject(DISH_DEFAULTS);
  });

  it("turns missing hardware fields into empty strings", () => {
    const row = { ...toRow(sampleMeta(), USER), hardware: { dish: "3 m", extra: 5 } as unknown as never };
    expect(fromRow(row).hardware).toEqual({ dish: "3 m", dishDiameterM: 4, ...DISH_DEFAULTS, feed: "", lna: "", sdr: "", gain: "" });
    const sized = { ...toRow(sampleMeta(), USER), hardware: { dishDiameterM: 3.5 } as unknown as never };
    expect(fromRow(sized).hardware.dishDiameterM).toBe(3.5);
    for (const bad of [0, -2, 150, NaN, "3"]) {
      const row = { ...toRow(sampleMeta(), USER), hardware: { dishDiameterM: bad } as unknown as never };
      expect(fromRow(row).hardware.dishDiameterM).toBe(4);
    }
  });
});

describe("metaFromRow", () => {
  it("is the inverse of toRow", () => {
    for (const meta of [
      sampleMeta(),
      sampleMeta({ source: "sdr", synthetic: null, interrupted: true }),
      sampleMeta({
        pointing: { mode: "tracking", azimuthDeg: 10, elevationDeg: 60, target: { frame: "galactic", lonDeg: 80, latDeg: -1.5 } },
      }),
    ]) {
      expect(metaFromRow(toRow(meta, USER))).toEqual(meta);
    }
  });
});

describe("helpers", () => {
  it("file path and size", () => {
    expect(spectraPath("u", "o")).toBe("u/o/spectra.f32le");
    expect(spectraBytes(sampleMeta())).toBe(3 * 4 * 4);
    expect(MAX_UPLOAD_BYTES).toBe(52_428_800);
  });
});

describe("pack sky", () => {
  const sky = { name: "hi4pi-sky", version: 1, sha256: "ab".repeat(32), eta: 0.7 };
  const meta = sampleMeta({ synthetic: { ...sampleMeta().synthetic!, sky } });

  it("is labelled with the pack name wherever the source is shown", () => {
    expect(sourceLabel("synthetic", sky)).toBe("Synthetic · hi4pi-sky sky");
    expect(sourceLabel("synthetic", null)).toBe("Synthetic");
    expect(sourceLabel("synthetic")).toBe("Synthetic");
    expect(sourceLabel("sdr", sky)).toBe("SDR");
    expect(sourceLabel("file")).toBe("File");
  });

  it("travels in source_params, so the cloud summary has it too", () => {
    expect(summaryFromMeta(meta).sky).toEqual(sky);
    expect(summaryFromMeta(sampleMeta()).sky).toBeNull();
    const row = toRow(meta, USER);
    expect(row.source_params?.sky).toEqual(sky);
    expect(fromRow(row).sky).toEqual(sky);
    expect(metaFromRow(row).synthetic?.sky).toEqual(sky);
  });

  it("keeps the local-only reference flag out of the row", () => {
    expect(Object.keys(toRow({ ...meta, reference: true }, USER))).not.toContain("reference");
  });
});
