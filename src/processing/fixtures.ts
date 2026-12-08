/** Test data shared by the processing screen's tests: the stored run of the contract fixture and its ON recording. */

import file from "../../src-tauri/tests/fixtures/processing-file.json";
import type { ObservationMeta } from "../lib/observation";
import type { ProcessRequest, ProcessResponse } from "./api";
import type { Run } from "./plotData";

/** A 3-point velocity grid (−1, −0.5, 0 km/s), a 2-channel band, a tangent at 110 km/s and the hi4pi-sky pack. */
export const RUN: Run = {
  request: file.request as ProcessRequest,
  response: file.response as ProcessResponse,
  processedAt: file.processedAt,
};

export const META: ObservationMeta = {
  schemaVersion: 2,
  id: RUN.request.id,
  startedAt: "2026-12-08T20:00:00Z",
  endedAt: "2026-12-08T20:10:00Z",
  targetName: "l = 30°",
  notes: "",
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  pointing: { mode: "fixed", azimuthDeg: 180, elevationDeg: 49.6, target: null },
  format: { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2, integrationS: 1, unit: "kelvin" },
  spectrumCount: 600,
  source: "synthetic",
  synthetic: null,
  hardware: { dish: "", dishDiameterM: 4, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "", sdr: "", gain: "" },
  deviceName: "lab",
  appVersion: "0.3.0",
  spectraFile: "spectra.f32le",
  spectraSha256: "00".repeat(32),
  preview: [],
  interrupted: false,
};
