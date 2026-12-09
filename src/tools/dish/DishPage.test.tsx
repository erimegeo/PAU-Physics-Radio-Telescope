import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DishInput, DishOutput } from "../../lib/api";
import type { Settings } from "../../observe/api";
import type { PackRow } from "../../packs/packs";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import { computeDish, dishForm, dishInput, saveDish } from "./dish";
import { DishView } from "./DishPage";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: {
    dish: "PAU dish",
    dishDiameterM: 4,
    fOverD: 0.45,
    surfaceRmsMm: 5,
    apertureEfficiency: 0.6,
    mainBeamEfficiency: 0.65,
    feed: "cantenna",
    lna: "SAWbird+ H1",
    sdr: "RTL-SDR Blog V4",
    gain: "40",
  },
  deviceName: "lab",
};
const DEFAULTS: DishInput = {
  diameterM: 4,
  fOverD: 0.4,
  ribCount: 24,
  hubRadiusM: 0.15,
  tableStepMm: 50,
  frequencyMhz: 1420.405,
  surfaceRmsMm: 8,
  apertureEfficiency: 0.55,
};
const OUTPUT = {
  wavelengthMm: 211.06,
  focalLengthM: 1.8,
  depthMm: 555.6,
  beamwidthDeg: 3.6936,
  gainDbi: 33.3,
  ruzeEfficiency: 0.915,
} as DishOutput;
const DIAMETER_ERROR = "Dish diameter must be between 0.3 and 100 meters.";

/** The Rust side: the settings above, the calculator defaults, and `setError` thrown by the save. */
function backend(setError?: unknown) {
  invoke.mockImplementation(async (name: string) => {
    if (name === "observe_settings_get") return SETTINGS;
    if (name === "observe_settings_set") {
      if (setError) throw setError;
      return undefined;
    }
    if (name === "dish_defaults") return DEFAULTS;
    if (name === "dish_compute") return OUTPUT;
    throw new Error(`unexpected command ${name}`);
  });
}

const written = () => invoke.mock.calls.filter(([name]) => name === "observe_settings_set").map(([, body]) => body.settings);

function view(overrides: Partial<Parameters<typeof DishView>[0]> = {}) {
  return renderToStaticMarkup(
    <DishView
      form={dishForm(SETTINGS.hardware)}
      errors={{}}
      output={null}
      failure={null}
      saving={false}
      note={null}
      onChange={() => undefined}
      onSave={() => undefined}
      onOpenCalculator={() => undefined}
      pack={null}
      onOpenPacks={() => undefined}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  invoke.mockReset();
});

describe("DishPage", () => {
  it("shows the six inputs with the saved values", () => {
    const html = view();
    for (const [key, value] of [
      ["dish", "PAU dish"],
      ["dishDiameterM", "4"],
      ["fOverD", "0.45"],
      ["surfaceRmsMm", "5"],
      ["apertureEfficiency", "0.6"],
      ["mainBeamEfficiency", "0.65"],
    ]) {
      expect(html).toMatch(new RegExp(`id="dish-page-${key}"[^>]*value="${value}"`));
    }
    expect(html.match(/<input /g)).toHaveLength(6);
    expect(html).toContain("Open dish calculator");
  });

  it("names the sky pack recommended for the saved dish and whether it is installed", () => {
    const row = (name: string, installed: boolean) => ({ name, installed: installed ? {} : null, server: {} }) as PackRow;
    expect(view({ pack: { row: row("hi4pi-sky", true), serves: true } })).toContain("Recommended sky pack: hi4pi-sky (installed).");
    expect(view({ pack: { row: row("hi4pi-sky-fine", false), serves: true } })).toContain(
      "Recommended sky pack: hi4pi-sky-fine (not installed).",
    );
    expect(view({ pack: { row: row("hi4pi-sky-full", false), serves: false } })).toContain(
      "No sky pack is fine enough for this dish; hi4pi-sky-full comes closest (not installed).",
    );
    expect(view()).toContain("No HI sky pack is installed or offered by the server.");
    expect(view()).toContain("Open Data packs");
    const listing = view({ pack: undefined });
    expect(listing).toContain("Checking the data packs…");
    expect(listing).not.toContain("No HI sky pack");
  });

  it("computes the derived values of the saved dish with the calculator's rib count, hub and step", async () => {
    backend();
    const output = await computeDish(SETTINGS.hardware);
    expect(invoke).toHaveBeenCalledWith("dish_compute", {
      input: { ...DEFAULTS, diameterM: 4, fOverD: 0.45, surfaceRmsMm: 5, apertureEfficiency: 0.6 },
    });
    expect(view({ output })).toContain("3.7°");
  });

  it("keeps the hub inside the smallest dish so it still computes", () => {
    expect(dishInput(DEFAULTS, { ...SETTINGS.hardware, dishDiameterM: 0.3 }).hubRadiusM).toBeLessThan(0.15);
  });

  it("shows the command's diameter error on the diameter field", async () => {
    backend([{ field: "hardware.dishDiameterM", message: DIAMETER_ERROR }]);
    const result = await saveDish({ ...dishForm(SETTINGS.hardware), dishDiameterM: "0.1" });
    expect(written()[0].hardware.dishDiameterM).toBe(0.1);
    expect(result).toEqual({ ok: false, errors: { dishDiameterM: DIAMETER_ERROR }, other: [] });
    if (result.ok) return;
    expect(view({ errors: result.errors })).toMatch(new RegExp(`id="dish-page-dishDiameterM-error">${DIAMETER_ERROR}`));
  });

  it("saves only the dish fields over the settings as saved now", async () => {
    backend();
    const form = { ...dishForm(SETTINGS.hardware), dish: " New dish ", dishDiameterM: "10", mainBeamEfficiency: "0.8" };
    const result = await saveDish(form);
    const settings = { ...SETTINGS, hardware: { ...SETTINGS.hardware, dish: "New dish", dishDiameterM: 10, mainBeamEfficiency: 0.8 } };
    expect(written()).toEqual([settings]);
    expect(written()[0].hardware.feed).toBe("cantenna");
    expect(result).toEqual({ ok: true, settings });
  });

  it("refuses text that is not a number without saving", async () => {
    backend();
    const result = await saveDish({ ...dishForm(SETTINGS.hardware), fOverD: "0,4" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors)).toEqual(["fOverD"]);
    expect(written()).toEqual([]);
  });

  it("lists errors of fields that are not on the page as text", async () => {
    backend([{ field: "site.latitudeDeg", message: "Latitude must be between −90 and 90 degrees." }]);
    expect(await saveDish(dishForm(SETTINGS.hardware))).toEqual({
      ok: false,
      errors: {},
      other: ["Latitude must be between −90 and 90 degrees."],
    });
  });
});
