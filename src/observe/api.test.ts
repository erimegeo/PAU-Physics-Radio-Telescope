import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ObservationMeta } from "../lib/observation";
import fixtures from "../../src-tauri/tests/fixtures/ipc.json";
import { tauriBackend } from "../update/backend";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";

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
  observe_delete_local: (body) => api.observeDeleteLocal(body.id),
  observe_mark_uploaded: (body) => api.observeMarkUploaded(body.id, body.sync),
  observe_clear_uploaded: (body) => api.observeClearUploaded(body.id),
  observe_update_text: (body) => api.observeUpdateText(body.id, body.targetName, body.notes),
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
