import { beforeEach, describe, expect, it, vi } from "vitest";
import fixtures from "../../src-tauri/tests/fixtures/ipc.json";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import * as api from "./api";

type Fixtures = typeof fixtures;

/** Interface call for each command, given the request body from the contract file. */
const calls: { [Command in keyof Fixtures]: (body: Fixtures[Command]) => Promise<unknown> } = {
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
