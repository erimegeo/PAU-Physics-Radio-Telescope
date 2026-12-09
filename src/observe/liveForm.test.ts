import { beforeEach, describe, expect, it, vi } from "vitest";
import { HI_REST_HZ, type SyntheticParams } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import type { Settings } from "./api";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

import {
  belowHorizonWarning,
  buildRequest,
  chosenPack,
  defaultSky,
  HI_REST_MHZ,
  initialForm,
  liveSettings,
  mapServerErrors,
  megahertzText,
  NUMBER_MESSAGE,
  skyChoice,
  startLive,
  withField,
  withReference,
  type LiveForm,
} from "./liveForm";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "4 m", dishDiameterM: 3.5, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "cantenna", lna: "SAWbird+ H1", sdr: "RTL-SDR Blog V4", gain: "40" },
  deviceName: "lab",
};

const PACK = { name: "hi4pi-sky", version: 2, kind: "hi-cube", sha256: "cd".repeat(32) } as unknown as InstalledPack;

const DEFAULTS: SyntheticParams = {
  centerFrequencyHz: 1_420_405_000,
  sampleRateHz: 2_400_000,
  channels: 2048,
  integrationS: 1,
  systemTemperatureK: 150,
  components: [{ amplitudeK: 30, offsetHz: 20_000, fwhmHz: 110_000 }],
  seed: 1,
  rfi: null,
};

describe("initialForm and megahertzText", () => {
  it("writes frequencies without floating-point residue", () => {
    expect(megahertzText(HI_REST_HZ)).toBe("1420.405751768");
    expect(HI_REST_MHZ).toBe("1420.405751768");
    const form = initialForm(SETTINGS, DEFAULTS);
    expect(form.frequency).toBe("1420.405");
    expect(form.sampleRate).toBe("2.4");
    expect(form.restFrequency).toBe(HI_REST_MHZ);
  });
});

describe("buildRequest", () => {
  it("takes the dish from the saved settings and the feed, LNA, SDR and gain from the form", () => {
    const dish = { ...SETTINGS.hardware, dish: "PAU", dishDiameterM: 6.2, fOverD: 0.5, surfaceRmsMm: 3, apertureEfficiency: 0.6, mainBeamEfficiency: 0.62 };
    const form = { ...initialForm(SETTINGS, DEFAULTS), feed: " horn ", gain: "30" };
    expect(buildRequest(form, dish, DEFAULTS, null).request?.setup.hardware).toEqual({ ...dish, feed: "horn", gain: "30" });
  });

  it("sends the band, rest frequency and fixed pointing from the form", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), frequency: "100.1", sampleRate: "2.048", restFrequency: "1665.402", channels: "1024" };
    const { request, errors } = buildRequest(form, SETTINGS.hardware, DEFAULTS, null);
    expect(errors).toEqual({});
    expect(request?.synthetic).toMatchObject({ centerFrequencyHz: 100_100_000, sampleRateHz: 2_048_000, channels: 1024, rfi: null });
    expect(request?.restFrequencyHz).toBeCloseTo(1_665_402_000, 3);
    expect(request?.setup.pointing).toEqual({ mode: "fixed", azimuthDeg: 180, elevationDeg: 45, target: null });
    expect(request?.maxDurationS).toBe(300);
    expect(request?.timeScale).toBe(1);
  });

  it("adds the interference of the synthetic source only when switched on", () => {
    const on = { ...initialForm(SETTINGS, DEFAULTS), rfi: "on", carrierOffset: "250", burstWidth: "50" };
    expect(buildRequest(on, SETTINGS.hardware, DEFAULTS, null).request?.synthetic.rfi).toEqual({
      carrierOffsetHz: 250_000,
      carrierK: 2,
      burstsPerMinute: 6,
      burstDurationS: 0.3,
      burstWidthHz: 50_000,
      burstK: 10,
    });
    expect(buildRequest({ ...on, carrierOffset: " " }, SETTINGS.hardware, DEFAULTS, null).request?.synthetic.rfi?.carrierOffsetHz).toBeNull();
    // The RTL-SDR ignores the synthetic interference and speed.
    const sdr = buildRequest({ ...on, source: "sdr", timeScale: "100" }, SETTINGS.hardware, DEFAULTS, null).request;
    expect(sdr?.synthetic.rfi).toBeNull();
    expect(sdr?.timeScale).toBe(1);
  });

  it("reports unparseable numbers per field and builds nothing", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), integration: "1,5", height: "", durationMin: "" };
    const { request, errors } = buildRequest(form, SETTINGS.hardware, DEFAULTS, null);
    expect(request).toBeNull();
    expect(errors).toEqual({ integration: NUMBER_MESSAGE, height: NUMBER_MESSAGE });
  });

  it("tracks with the target position computed for now, and refuses a target below the horizon", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), mode: "tracking", targetLon: "30", targetLat: "0" };
    expect(buildRequest(form, SETTINGS.hardware, DEFAULTS, null).errors.targetLon).toMatch(/Waiting/);
    expect(buildRequest(form, SETTINGS.hardware, DEFAULTS, { azimuthDeg: 120, elevationDeg: -3 }).errors.targetLon).toMatch(/below the horizon/);
    const { request } = buildRequest(form, SETTINGS.hardware, DEFAULTS, { azimuthDeg: 359.999, elevationDeg: 49.6123 });
    expect(request?.setup.pointing).toEqual({
      mode: "tracking",
      azimuthDeg: 0,
      elevationDeg: 49.61,
      target: { frame: "galactic", lonDeg: 30, latDeg: 0 },
    });
  });
});

describe("pack sky", () => {
  const chosen = { ...initialForm(SETTINGS, DEFAULTS), sky: skyChoice(PACK) };

  it("sends the sky exactly when an installed pack is chosen", () => {
    const built = buildRequest(chosen, SETTINGS.hardware, DEFAULTS, null, [PACK]).request;
    expect(built?.synthetic.sky).toEqual({ name: "hi4pi-sky", version: 2, sha256: PACK.sha256, eta: 0.7 });
    expect(buildRequest(initialForm(SETTINGS, DEFAULTS), SETTINGS.hardware, DEFAULTS, null, [PACK]).request?.synthetic).not.toHaveProperty("sky");
    // The RTL-SDR has no sky.
    expect(buildRequest({ ...chosen, source: "sdr" }, SETTINGS.hardware, DEFAULTS, null, [PACK]).request?.synthetic).not.toHaveProperty("sky");
  });

  it("falls back to the built-in components when the pack is gone or changed", () => {
    expect(chosenPack(chosen, [])).toBeUndefined();
    const changed = { ...PACK, sha256: "ef".repeat(32) };
    expect(buildRequest(chosen, SETTINGS.hardware, DEFAULTS, null, [changed]).request?.synthetic).not.toHaveProperty("sky");
  });

  it("defaults to the installed pack recommended for the dish", () => {
    const cube = (name: string, fwhmDeg: number, step: number, sizeBytes: number) =>
      ({ ...PACK, name, sizeBytes, header: { resolution: { fwhmDeg }, grid: { dlDeg: step, dbDeg: step } } }) as InstalledPack;
    const [sky, fine] = [cube("hi4pi-sky", 2.5, 1, 44_700_000), cube("hi4pi-sky-fine", 0.5, 0.25, 710_000_000)];
    expect(defaultSky([fine, sky], 4)).toBe(skyChoice(sky));
    expect(defaultSky([fine, sky], 10)).toBe(skyChoice(fine));
    expect(defaultSky([], 4)).toBe("");
  });

  it("simulates the sky with the main-beam efficiency of the saved dish", () => {
    const dish = { ...SETTINGS.hardware, mainBeamEfficiency: 0.6 };
    expect(initialForm(SETTINGS, DEFAULTS)).not.toHaveProperty("eta");
    // A form remembered by an older version may still carry its own η; it is ignored.
    const old = { ...chosen, eta: "0.9" } as LiveForm;
    const { request, errors } = buildRequest(old, dish, DEFAULTS, null, [PACK]);
    expect(errors).toEqual({});
    expect(request?.synthetic.sky?.eta).toBe(0.6);
  });
});

describe("liveSettings", () => {
  it("writes the site, device name, feed, LNA, SDR and gain over the settings as saved, and keeps the dish", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), latitude: "40", feed: "horn", deviceName: "pc" };
    const setup = buildRequest(form, SETTINGS.hardware, DEFAULTS, null).request!.setup;
    // The Dish page saved another dish after this page opened.
    const current = { ...SETTINGS, hardware: { ...SETTINGS.hardware, dish: "new", dishDiameterM: 10, fOverD: 0.5, mainBeamEfficiency: 0.6 } };
    expect(liveSettings(setup)(current)).toEqual({
      site: { ...SETTINGS.site, latitudeDeg: 40 },
      deviceName: "pc",
      hardware: { ...current.hardware, feed: "horn" },
    });
  });
});

describe("startLive", () => {
  // The Dish page saved another dish, and the Live fields changed elsewhere, after this form was made.
  const CURRENT: Settings = {
    ...SETTINGS,
    deviceName: "old",
    hardware: { ...SETTINGS.hardware, dish: "new dish", dishDiameterM: 10, fOverD: 0.5, surfaceRmsMm: 2, mainBeamEfficiency: 0.6, feed: "old feed" },
  };
  const FORM = { ...initialForm(SETTINGS, DEFAULTS), feed: "horn", deviceName: "lab-2" };
  const INFO = { id: "r1", startedAt: "2026-12-09T03:00:00Z" };
  const names = () => invoke.mock.calls.map(([name]) => name);
  const body = (name: string) => invoke.mock.calls.find(([called]) => called === name)?.[1];

  /** The Rust side; `start` and `save` are thrown by `observe_start` and `observe_settings_set`. */
  function backend({ start, save }: { start?: unknown; save?: unknown } = {}) {
    invoke.mockImplementation(async (name: string) => {
      if (name === "observe_settings_get") return CURRENT;
      if (name === "observe_start") {
        if (start) throw start;
        return INFO;
      }
      if (name === "observe_settings_set") {
        if (save) throw save;
        return undefined;
      }
      throw new Error(`unexpected command ${name}`);
    });
  }

  beforeEach(() => {
    invoke.mockReset();
  });

  it("starts with the dish as saved now and the form's feed, LNA, SDR and gain, then remembers the Live fields", async () => {
    backend();
    const result = await startLive(FORM, DEFAULTS, null);
    expect(names()).toEqual(["observe_settings_get", "observe_start", "observe_settings_get", "observe_settings_set"]);
    const { lna, sdr, gain } = SETTINGS.hardware;
    expect(body("observe_start").request.setup.hardware).toEqual({ ...CURRENT.hardware, feed: "horn", lna, sdr, gain });
    const saved = { site: SETTINGS.site, deviceName: "lab-2", hardware: { ...CURRENT.hardware, feed: "horn", lna, sdr, gain } };
    expect(body("observe_settings_set").settings).toEqual(saved);
    expect(result).toEqual({ ok: true, settings: saved, warning: null });
  });

  it("saves nothing when the form or the start is refused", async () => {
    backend();
    expect(await startLive({ ...FORM, integration: "x" }, DEFAULTS, null)).toEqual({ ok: false, errors: { integration: NUMBER_MESSAGE }, other: [] });
    expect(names()).toEqual(["observe_settings_get"]);

    invoke.mockReset();
    backend({ start: [{ field: "pointing.elevationDeg", message: "Elevation must be between 0 and 90 degrees." }] });
    expect(await startLive(FORM, DEFAULTS, null)).toEqual({
      ok: false,
      errors: { elevation: "Elevation must be between 0 and 90 degrees." },
      other: [],
    });
    expect(names()).not.toContain("observe_settings_set");

    invoke.mockReset();
    backend({ start: "A recording is already running. Stop it first." });
    await expect(startLive(FORM, DEFAULTS, null)).rejects.toBe("A recording is already running. Stop it first.");
    expect(names()).not.toContain("observe_settings_set");
  });

  it("simulates a pack's sky with the main-beam efficiency saved now", async () => {
    backend();
    await startLive({ ...FORM, sky: skyChoice(PACK) }, DEFAULTS, null, [PACK]);
    expect(body("observe_start").request.synthetic.sky).toEqual({ name: "hi4pi-sky", version: 2, sha256: PACK.sha256, eta: 0.6 });
  });

  it("reports a failed save after the start as a warning, not an error", async () => {
    backend({ save: "Could not save settings: disk full" });
    const result = await startLive(FORM, DEFAULTS, null);
    expect(result).toMatchObject({ ok: true, settings: CURRENT });
    expect(result.ok && result.warning).toContain("Could not save settings: disk full");
  });
});

describe("mapServerErrors", () => {
  it("puts known fields on the form and keeps the rest as text", () => {
    const { fields, other } = mapServerErrors([
      { field: "site.latitudeDeg", message: "Latitude must be between −90 and 90 degrees." },
      { field: "synthetic.centerFrequencyHz", message: "With the RTL-SDR, center frequency must be 24 MHz to 2.2 GHz." },
      { field: "synthetic.centerFrequencyHz", message: "second message is dropped" },
      { field: "synthetic.components", message: "At most 8 components can be defined." },
      // The dish is not on this form; it is changed on the Dish page.
      { field: "hardware.dishDiameterM", message: "Dish diameter must be between 0.3 and 100 meters." },
    ]);
    expect(fields).toEqual({
      latitude: "Latitude must be between −90 and 90 degrees.",
      frequency: "With the RTL-SDR, center frequency must be 24 MHz to 2.2 GHz.",
    });
    expect(other).toEqual(["At most 8 components can be defined.", "Dish diameter must be between 0.3 and 100 meters."]);
  });
});

describe("reference recording", () => {
  it("is off by default and travels in the setup", () => {
    const form = initialForm(SETTINGS, DEFAULTS);
    expect(form.reference).toBe("off");
    expect(buildRequest(form, SETTINGS.hardware, DEFAULTS, null).request?.setup.reference).toBe(false);
    expect(buildRequest({ ...form, reference: "on" }, SETTINGS.hardware, DEFAULTS, null).request?.setup.reference).toBe(true);
  });

  it("withReference tracks the direction in galactic coordinates and flags the recording", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), targetFrame: "equatorial", targetLon: "280", targetLat: "5" };
    const next = withReference(form, { lDeg: 145.7429, bDeg: -52.3331 });
    expect(next).toMatchObject({ mode: "tracking", targetFrame: "galactic", targetLon: "145.74", targetLat: "-52.33", reference: "tracked" });
    expect(buildRequest(next, SETTINGS.hardware, DEFAULTS, { azimuthDeg: 10, elevationDeg: 40 }).request?.setup.reference).toBe(true);
    expect(form.reference).toBe("off");
  });

  it("drops the flag of a tracked reference when the target changes, and keeps one the user set", () => {
    const tracked = withReference(initialForm(SETTINGS, DEFAULTS), { lDeg: 145.74, bDeg: -52.33 });
    for (const [key, value] of [["targetLon", "30"], ["targetLat", "0"], ["targetFrame", "equatorial"], ["mode", "fixed"], ["azimuth", "90"], ["elevation", "30"]] as const) {
      expect(withField(tracked, key, value).reference).toBe("off");
    }
    // The same value, a new name or another setting keeps the direction, and so the flag.
    for (const [key, value] of [["targetLon", "145.74"], ["targetName", "Reference"], ["notes", "clear sky"], ["integration", "2"]] as const) {
      expect(withField(tracked, key, value).reference).toBe("tracked");
    }
    const ticked = withField(initialForm(SETTINGS, DEFAULTS), "reference", "on");
    expect(withField(withField(ticked, "mode", "tracking"), "targetLon", "30").reference).toBe("on");
    expect(withField(tracked, "reference", "off").reference).toBe("off");
    expect(withField(tracked, "targetLon", "30")).toMatchObject({ targetLon: "30", targetLat: "-52.33" });
  });
});

describe("belowHorizonWarning", () => {
  const pack = { name: "hi4pi-sky" } as InstalledPack;
  const tracking = { ...initialForm(SETTINGS, DEFAULTS), mode: "tracking" };
  const WARNING = "The target is below the horizon: the synthetic sky has no HI line now.";

  it("warns only for a tracked target below the horizon over a pack's sky", () => {
    expect(belowHorizonWarning(tracking, pack, true)).toBe(WARNING);
    expect(belowHorizonWarning(tracking, pack, false)).toBeNull();
    expect(belowHorizonWarning(tracking, undefined, true)).toBeNull();
    expect(belowHorizonWarning({ ...tracking, mode: "fixed" }, pack, true)).toBeNull();
    expect(belowHorizonWarning({ ...tracking, source: "sdr" }, pack, true)).toBeNull();
  });
});
