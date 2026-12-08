/** Sample observation metadata used in tests. */

import type { ObservationMeta } from "./observation";

export function sampleMeta(overrides: Partial<ObservationMeta> = {}): ObservationMeta {
  return {
    schemaVersion: 2,
    id: "3f2b8c1e-7a4d-4e0b-9c55-0a1b2c3d4e5f",
    startedAt: "2026-11-27T19:00:00Z",
    endedAt: "2026-11-27T19:00:03Z",
    targetName: "Cygnus, l = 80°",
    notes: "test",
    site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
    pointing: { mode: "fixed", azimuthDeg: 180, elevationDeg: 45, target: null },
    format: { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 4, integrationS: 1, unit: "raw" },
    spectrumCount: 3,
    source: "synthetic",
    synthetic: {
      centerFrequencyHz: 1_420_405_000,
      sampleRateHz: 2_400_000,
      channels: 4,
      integrationS: 1,
      systemTemperatureK: 150,
      components: [{ amplitudeK: 30, offsetHz: 20_000, fwhmHz: 110_000 }],
      seed: 7,
    },
    hardware: { dish: "3 m", dishDiameterM: 3, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "SAWbird+ H1", sdr: "", gain: "" },
    deviceName: "lab-mac",
    appVersion: "0.1.0",
    spectraFile: "spectra.f32le",
    spectraSha256: "a".repeat(64),
    preview: [150, 151, 152, 153],
    interrupted: false,
    ...overrides,
  };
}
