import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";
import type { PackSky } from "../lib/observation";
import fixtures from "../../src-tauri/tests/fixtures/ipc.json";
import file from "../../src-tauri/tests/fixtures/processing-file.json";
import point from "../../src-tauri/tests/fixtures/tangent-point.json";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(null);
});

/** Every key of `T`, checked by the compiler: a missing or extra key does not compile. */
function keys<T>(all: Record<keyof T, true>): string[] {
  return Object.keys(all).sort();
}

const sorted = (value: object) => Object.keys(value).sort();

type Variant<U, K> = Extract<U, { kind: K }>;

describe("defaults", () => {
  it("the UI sends rt-core's defaults (ipc_contract.rs checks the same body against Params::default())", () => {
    expect(fixtures.process_observation.request.params).toEqual(api.DEFAULT_PARAMS);
    expect(api.DEFAULT_Y_FACTOR).toEqual({ tHotK: 290, tColdK: 10 });
  });
});

describe("processing.json", () => {
  // The Rust serialization of a ProcessingFile is pinned to this file by a test in processing_cmd_tests.rs.
  it("the shared fixture has the keys of the TypeScript types", () => {
    const { request, response } = file;
    const p = keys<api.Profile>({ v0Kms: true, dvKms: true, values: true });
    const direction = keys<api.Direction>({ lDeg: true, bDeg: true });
    expect(sorted(file)).toEqual(
      keys<api.ProcessingFile>({ schemaVersion: true, appVersion: true, processedAt: true, request: true, response: true }),
    );
    expect(sorted(request)).toEqual(
      keys<api.ProcessRequest>({
        id: true, onRanges: true, target: true, reference: true, calibration: true, pack: true, params: true,
      }),
    );
    expect(sorted(request.target)).toEqual(direction);
    expect(sorted(request.reference)).toEqual(
      keys<Variant<api.ReferenceRequest, "sky">>({ kind: true, id: true, ranges: true }),
    );
    expect(sorted(request.calibration)).toEqual(
      keys<Variant<api.CalibrationRequest, "yFactor">>({ kind: true, hot: true, cold: true, tHotK: true, tColdK: true }),
    );
    expect(sorted(request.calibration.hot)).toEqual(keys<api.Selection>({ id: true, ranges: true }));
    expect(sorted(request.params)).toEqual(sorted(api.DEFAULT_PARAMS));
    expect(request.params.lineWindowKms).toHaveLength(2);
    expect(request.onRanges[0]).toHaveLength(2);

    expect(sorted(response)).toEqual(
      keys<api.ProcessResponse>({
        result: true, onRanges: true, direction: true, referenceDirection: true, beamFwhmDeg: true, sky: true,
        modelK: true, referenceLineK: true, modelTBOnGrid: true, residualRmsK: true, warnings: true,
      }),
    );
    expect(sorted(response.direction)).toEqual(direction);
    expect(sorted(response.referenceDirection)).toEqual(direction);
    expect(sorted(response.sky)).toEqual(
      keys<api.SkyInfo>({ name: true, version: true, sha256: true, effectiveFwhmDeg: true, attribution: true }),
    );
    expect(sorted(response.modelK)).toEqual(p);
    expect(sorted(response.referenceLineK)).toEqual(p);
    expect(sorted(response.result)).toEqual(
      keys<api.Processed>({
        rawMean: true, flaggedMean: true, refMean: true, flaggedFraction: true, velocity: true, a: true, b: true,
        aBaseline: true, baseline: true, tBBaseline: true, tA: true, tB: true, tBSmoothed: true, smoothingSpanKms: true, tSysK: true,
        tRxK: true, lineWindowKms: true, rmsK: true, expectedRmsK: true, tangent: true, tangentNote: true,
      }),
    );
    expect(sorted(response.result.velocity)).toEqual(p);
    expect(sorted(response.result.tangent)).toEqual(
      keys<api.Tangent>({
        vMaxKms: true, thresholdVKms: true, smoothingKms: true, rmsK: true, thresholdK: true, fitWindowKms: true, fitAmplitudesK: true,
        fitRmsK: true, rKpc: true, vKms: true,
      }),
    );
    expect(response.result.lineWindowKms).toHaveLength(2);
    expect([response.result.tangent?.fitWindowKms.length, response.result.tangent?.fitAmplitudesK.length]).toEqual([2, 3]);
  });
});

describe("rotation curve", () => {
  // The Rust serialization of a TangentPoint is pinned to this file by a test in processing_cmd_tests.rs.
  it("a point has the keys of the TypeScript type", () => {
    expect(sorted(point)).toEqual(
      keys<api.TangentPoint>({
        id: true, targetName: true, startedAt: true, source: true, sky: true, lDeg: true, bDeg: true, vMaxKms: true, thresholdVKms: true,
        smoothingKms: true, thresholdK: true, rKpc: true, vKms: true,
      }),
    );
    expect(sorted(point.sky)).toEqual(keys<PackSky>({ name: true, version: true, sha256: true, eta: true }));
  });
});

describe("bindings", () => {
  it("processingTangentsExportCsv passes the file name and the text (outside the contract file: it opens a dialog)", async () => {
    await api.processingTangentsExportCsv("curve.csv", "a,b\n");
    expect(invoke).toHaveBeenCalledWith("processing_tangents_export_csv", { fileName: "curve.csv", csv: "a,b\n" });
  });

  it("processingExportCsv passes the file name and the text (outside the contract file: it opens a dialog)", async () => {
    await api.processingExportCsv("profile.csv", "a,b\n");
    expect(invoke).toHaveBeenCalledWith("processing_export_csv", { fileName: "profile.csv", csv: "a,b\n" });
  });

  it("processingGet passes null through for an observation without a run", async () => {
    expect(await api.processingGet(fixtures.processing_get.id)).toBeNull();
    expect(invoke).toHaveBeenCalledWith("processing_get", { id: fixtures.processing_get.id });
  });
});
