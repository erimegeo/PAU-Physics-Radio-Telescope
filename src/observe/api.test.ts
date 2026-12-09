import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ObservationMeta } from "../lib/observation";
import fixtures from "../../src-tauri/tests/fixtures/ipc.json";
import { tauriBackend } from "../update/backend";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";
import * as packsApi from "../packs/api";
import * as processingApi from "../processing/api";

type Fixtures = typeof fixtures;

/** Interface call for each command, given the request body from the contract file. */
const calls: { [Command in keyof Fixtures]: (body: Fixtures[Command]) => Promise<unknown> } = {
  app_platform: () => tauriBackend().platform(),
  observe_settings_get: () => api.observeSettingsGet(),
  observe_settings_set: (body) => api.observeSettingsSet(body.settings),
  observe_synthetic_defaults: () => api.observeSyntheticDefaults(),
  observe_start: (body) => api.observeStart(body.request as api.StartRequest),
  observe_stop: () => api.observeStop(),
  observe_status: () => api.observeStatus(),
  observe_list_local: () => api.observeListLocal(),
  observe_read_spectra: (body) => api.observeReadSpectra(body.id),
  observe_read_flags: (body) => api.observeReadFlags(body.id),
  observe_live_rows: (body) => {
    invoke.mockResolvedValue(new ArrayBuffer(0));
    return api.observeLiveRows(body.from);
  },
  astro_pointing: (body) => api.astroPointing(body.request as api.PointingRequest),
  observe_delete_local: (body) => api.observeDeleteLocal(body.id),
  observe_mark_uploaded: (body) => api.observeMarkUploaded(body.id, body.sync),
  observe_clear_uploaded: (body) => api.observeClearUploaded(body.id),
  observe_update_text: (body) => api.observeUpdateText(body.id, body.targetName, body.notes),
  packs_list: () => packsApi.packsList(),
  packs_remove: (body) => packsApi.packsRemove(body.name),
  packs_download_cancel: (body) => packsApi.packsDownloadCancel(body.name),
  packs_install_file: (body) => packsApi.packsInstallFile(body.path),
  process_observation: (body) => processingApi.processObservation(body.request as processingApi.ProcessRequest),
  processing_get: (body) => processingApi.processingGet(body.id),
  reference_suggest: (body) => processingApi.referenceSuggest(body.request),
  processing_suggest_same_reference: (body) =>
    processingApi.processingSuggestSameReference(body.request as processingApi.SameReferenceRequest),
  processing_tangents: (body) => processingApi.processingTangents(body.r0Kpc, body.v0Kms),
};

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("contract with the Rust commands", () => {
  // The same fixture is checked against the real commands in src-tauri/tests/ipc_contract.rs.
  for (const command of Object.keys(fixtures) as (keyof Fixtures)[]) {
    it(`${command} is called with the name and body from the contract`, async () => {
      await (calls[command] as (body: unknown) => Promise<unknown>)(fixtures[command]);
      expect(invoke).toHaveBeenCalledTimes(1);
      const [name, body] = invoke.mock.calls[0];
      expect(name).toBe(command);
      expect(body ?? {}).toEqual(fixtures[command]);
    });
  }
});

describe("observeImport", () => {
  it("sends the bytes as an ArrayBuffer body and the metadata in the x-import header", async () => {
    const meta = { id: "22222222-2222-4222-8222-222222222222", targetName: "Cygnus, l = 80°; 100 %" } as ObservationMeta;
    const sync = {
      uploadedAt: "2026-11-27T20:00:00.000Z",
      ownerId: "11111111-1111-4111-8111-111111111111",
      invalidation: { at: "2026-11-28T08:00:00.000Z", by: "11111111-1111-4111-8111-111111111111", reason: "bad pointing" },
    };
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    await api.observeImport(meta, sync, bytes);

    expect(invoke).toHaveBeenCalledTimes(1);
    const [name, body, options] = invoke.mock.calls[0];
    expect(name).toBe("observe_import");
    expect(body).toBeInstanceOf(ArrayBuffer);
    expect(Array.isArray(body)).toBe(false);
    expect(body).toBe(bytes);
    const header = options.headers["x-import"] as string;
    expect(header).toMatch(/^[A-Za-z0-9\-_.!~*'()%]*$/);
    expect(JSON.parse(decodeURIComponent(header))).toEqual({ meta, sync });
  });
});

describe("error shapes", () => {
  it("field errors arrive as an array and are returned as a result", async () => {
    invoke.mockRejectedValue([{ field: "pointing.azimuthDeg", message: "Azimuth must be at least 0 and less than 360 degrees." }]);
    const result = await api.observeStart(fixtures.observe_start.request as api.StartRequest);
    expect(result).toEqual({
      ok: false,
      errors: [{ field: "pointing.azimuthDeg", message: "Azimuth must be at least 0 and less than 360 degrees." }],
    });
  });

  it("a general error arrives as a string and is thrown", async () => {
    invoke.mockRejectedValue("A recording is already running. Stop it first.");
    await expect(api.observeStart(fixtures.observe_start.request as api.StartRequest)).rejects.toBe(
      "A recording is already running. Stop it first.",
    );
  });

  it("a successful response returns the value", async () => {
    invoke.mockResolvedValue({ id: "x" });
    expect(await api.observeStart(fixtures.observe_start.request as api.StartRequest)).toEqual({ ok: true, value: { id: "x" } });
  });
});

describe("observeSettingsUpdate", () => {
  const saved = fixtures.observe_settings_set.settings;
  const current = { ...saved, hardware: { ...saved.hardware, fOverD: 0.5 } };
  const setCalls = () => invoke.mock.calls.filter(([name]) => name === "observe_settings_set");

  it("applies the patch to the settings as saved now and saves only what it changes", async () => {
    invoke.mockImplementation(async (name: string) => (name === "observe_settings_get" ? current : undefined));
    const result = await api.observeSettingsUpdate((settings) => ({ ...settings, hardware: { ...settings.hardware, feed: "horn" } }));

    const written = { ...current, hardware: { ...current.hardware, feed: "horn" } };
    expect(setCalls()).toEqual([["observe_settings_set", { settings: written }]]);
    expect(written.hardware.fOverD).toBe(0.5);
    expect(result).toEqual({ ok: true, value: written });
  });

  it("returns the field errors of the save", async () => {
    const errors = [{ field: "hardware.fOverD", message: "f/D must be between 0.20 and 1.00." }];
    invoke.mockImplementation(async (name: string) => {
      if (name === "observe_settings_get") return current;
      throw errors;
    });
    expect(await api.observeSettingsUpdate((settings) => settings)).toEqual({ ok: false, errors });
  });
});

describe("decodeRowBatch", () => {
  /** Two rows of three bins, as laid out by `observe_live_rows`. */
  function sample(): ArrayBuffer {
    const buffer = new ArrayBuffer(16 + 2 * 3 * 4 + 2 * 4 + 2 * 2 + 2);
    const view = new DataView(buffer);
    view.setBigUint64(0, 5n, true);
    view.setUint32(8, 2, true);
    view.setUint32(12, 3, true);
    [1, 2, 3, 4, 5, 6].forEach((v, i) => view.setFloat32(16 + i * 4, v, true));
    [10.5, 20.5].forEach((v, i) => view.setFloat32(40 + i * 4, v, true));
    [7, 300].forEach((v, i) => view.setUint16(48 + i * 2, v, true));
    view.setUint8(52, 0);
    view.setUint8(53, 1);
    return buffer;
  }

  it("reads the fields from known bytes", () => {
    const batch = api.decodeRowBatch(sample());
    expect(batch.from).toBe(5);
    expect(batch.count).toBe(2);
    expect(batch.bins).toBe(3);
    expect(Array.from(batch.values)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(batch.bandPower)).toEqual([10.5, 20.5]);
    expect(Array.from(batch.flagged)).toEqual([7, 300]);
    expect(Array.from(batch.burst)).toEqual([0, 1]);
  });

  it("throws when the length does not match the header", () => {
    expect(() => api.decodeRowBatch(sample().slice(0, 53))).toThrow(/length/);
    expect(() => api.decodeRowBatch(new ArrayBuffer(8))).toThrow(/length/);
  });

  it("observeLiveRows returns null for an empty body and a batch otherwise", async () => {
    invoke.mockResolvedValueOnce(new ArrayBuffer(0));
    expect(await api.observeLiveRows(0)).toBeNull();
    invoke.mockResolvedValueOnce(sample());
    expect((await api.observeLiveRows(5))?.count).toBe(2);
  });
});
