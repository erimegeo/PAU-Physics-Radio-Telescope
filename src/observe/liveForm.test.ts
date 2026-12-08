import { describe, expect, it } from "vitest";
import { DEFAULT_DISH_DIAMETER_M, HI_REST_HZ, type SyntheticParams } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import type { Settings } from "./api";
import {
  belowHorizonWarning,
  buildRequest,
  chosenPack,
  HI_REST_MHZ,
  initialForm,
  mapServerErrors,
  megahertzText,
  NUMBER_MESSAGE,
  skyChoice,
  withField,
  withReference,
} from "./liveForm";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "4 m", dishDiameterM: 3.5, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "cantenna", lna: "SAWbird+ H1", sdr: "RTL-SDR Blog V4", gain: "40" },
  deviceName: "lab",
};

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
    expect(form.dishDiameter).toBe("3.5");
  });
});

describe("buildRequest", () => {
  it("takes the dish diameter from the form, not the default", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), dishDiameter: "6.2" };
    const { request } = buildRequest(form, DEFAULTS, null);
    expect(request?.setup.hardware.dishDiameterM).toBe(6.2);
    expect(DEFAULT_DISH_DIAMETER_M).not.toBe(6.2);
    // An untouched form keeps the saved diameter.
    expect(buildRequest(initialForm(SETTINGS, DEFAULTS), DEFAULTS, null).request?.setup.hardware.dishDiameterM).toBe(3.5);
  });

  it("sends the band, rest frequency and fixed pointing from the form", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), frequency: "100.1", sampleRate: "2.048", restFrequency: "1665.402", channels: "1024" };
    const { request, errors } = buildRequest(form, DEFAULTS, null);
    expect(errors).toEqual({});
    expect(request?.synthetic).toMatchObject({ centerFrequencyHz: 100_100_000, sampleRateHz: 2_048_000, channels: 1024, rfi: null });
    expect(request?.restFrequencyHz).toBeCloseTo(1_665_402_000, 3);
    expect(request?.setup.pointing).toEqual({ mode: "fixed", azimuthDeg: 180, elevationDeg: 45, target: null });
    expect(request?.maxDurationS).toBe(300);
    expect(request?.timeScale).toBe(1);
  });

  it("adds the interference of the synthetic source only when switched on", () => {
    const on = { ...initialForm(SETTINGS, DEFAULTS), rfi: "on", carrierOffset: "250", burstWidth: "50" };
    expect(buildRequest(on, DEFAULTS, null).request?.synthetic.rfi).toEqual({
      carrierOffsetHz: 250_000,
      carrierK: 2,
      burstsPerMinute: 6,
      burstDurationS: 0.3,
      burstWidthHz: 50_000,
      burstK: 10,
    });
    expect(buildRequest({ ...on, carrierOffset: " " }, DEFAULTS, null).request?.synthetic.rfi?.carrierOffsetHz).toBeNull();
    // The RTL-SDR ignores the synthetic interference and speed.
    const sdr = buildRequest({ ...on, source: "sdr", timeScale: "100" }, DEFAULTS, null).request;
    expect(sdr?.synthetic.rfi).toBeNull();
    expect(sdr?.timeScale).toBe(1);
  });

  it("reports unparseable numbers per field and builds nothing", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), integration: "1,5", dishDiameter: "", durationMin: "" };
    const { request, errors } = buildRequest(form, DEFAULTS, null);
    expect(request).toBeNull();
    expect(errors).toEqual({ integration: NUMBER_MESSAGE, dishDiameter: NUMBER_MESSAGE });
  });

  it("tracks with the target position computed for now, and refuses a target below the horizon", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), mode: "tracking", targetLon: "30", targetLat: "0" };
    expect(buildRequest(form, DEFAULTS, null).errors.targetLon).toMatch(/Waiting/);
    expect(buildRequest(form, DEFAULTS, { azimuthDeg: 120, elevationDeg: -3 }).errors.targetLon).toMatch(/below the horizon/);
    const { request } = buildRequest(form, DEFAULTS, { azimuthDeg: 359.999, elevationDeg: 49.6123 });
    expect(request?.setup.pointing).toEqual({
      mode: "tracking",
      azimuthDeg: 0,
      elevationDeg: 49.61,
      target: { frame: "galactic", lonDeg: 30, latDeg: 0 },
    });
  });
});

describe("pack sky", () => {
  const PACK = { name: "hi4pi-sky", version: 2, kind: "hi-cube", sha256: "cd".repeat(32) } as unknown as InstalledPack;
  const chosen = { ...initialForm(SETTINGS, DEFAULTS), sky: skyChoice(PACK) };

  it("sends the sky exactly when an installed pack is chosen", () => {
    const built = buildRequest(chosen, DEFAULTS, null, [PACK]).request;
    expect(built?.synthetic.sky).toEqual({ name: "hi4pi-sky", version: 2, sha256: PACK.sha256, eta: 0.7 });
    expect(buildRequest(initialForm(SETTINGS, DEFAULTS), DEFAULTS, null, [PACK]).request?.synthetic).not.toHaveProperty("sky");
    // The RTL-SDR has no sky.
    expect(buildRequest({ ...chosen, source: "sdr" }, DEFAULTS, null, [PACK]).request?.synthetic).not.toHaveProperty("sky");
  });

  it("falls back to the built-in components when the pack is gone or changed", () => {
    expect(chosenPack(chosen, [])).toBeUndefined();
    const changed = { ...PACK, sha256: "ef".repeat(32) };
    expect(buildRequest(chosen, DEFAULTS, null, [changed]).request?.synthetic).not.toHaveProperty("sky");
  });

  it("requires η above 0 and at most 1", () => {
    for (const eta of ["0", "1.2", "abc"]) expect(buildRequest({ ...chosen, eta }, DEFAULTS, null, [PACK]).request).toBeNull();
    expect(buildRequest({ ...chosen, eta: "1" }, DEFAULTS, null, [PACK]).request?.synthetic.sky?.eta).toBe(1);
  });
});

describe("mapServerErrors", () => {
  it("puts known fields on the form and keeps the rest as text", () => {
    const { fields, other } = mapServerErrors([
      { field: "hardware.dishDiameterM", message: "Dish diameter must be between 0.3 and 100 meters." },
      { field: "synthetic.centerFrequencyHz", message: "With the RTL-SDR, center frequency must be 24 MHz to 2.2 GHz." },
      { field: "synthetic.centerFrequencyHz", message: "second message is dropped" },
      { field: "synthetic.components", message: "At most 8 components can be defined." },
    ]);
    expect(fields).toEqual({
      dishDiameter: "Dish diameter must be between 0.3 and 100 meters.",
      frequency: "With the RTL-SDR, center frequency must be 24 MHz to 2.2 GHz.",
    });
    expect(other).toEqual(["At most 8 components can be defined."]);
  });
});

describe("reference recording", () => {
  it("is off by default and travels in the setup", () => {
    const form = initialForm(SETTINGS, DEFAULTS);
    expect(form.reference).toBe("off");
    expect(buildRequest(form, DEFAULTS, null).request?.setup.reference).toBe(false);
    expect(buildRequest({ ...form, reference: "on" }, DEFAULTS, null).request?.setup.reference).toBe(true);
  });

  it("withReference tracks the direction in galactic coordinates and flags the recording", () => {
    const form = { ...initialForm(SETTINGS, DEFAULTS), targetFrame: "equatorial", targetLon: "280", targetLat: "5" };
    const next = withReference(form, { lDeg: 145.7429, bDeg: -52.3331 });
    expect(next).toMatchObject({ mode: "tracking", targetFrame: "galactic", targetLon: "145.74", targetLat: "-52.33", reference: "tracked" });
    expect(buildRequest(next, DEFAULTS, { azimuthDeg: 10, elevationDeg: 40 }).request?.setup.reference).toBe(true);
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
