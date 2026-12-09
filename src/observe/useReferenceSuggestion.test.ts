import { describe, expect, it } from "vitest";
import type { InstalledPack } from "../packs/api";
import { initialForm, skyChoice } from "./liveForm";
import { suggestionKey, suggestionPack, suggestRequest, wantsSuggestion } from "./useReferenceSuggestion";

const FORM = initialForm(
  {
    site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
    hardware: { dish: "", dishDiameterM: 4, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "", sdr: "", gain: "" },
    deviceName: "",
  },
  { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2048, integrationS: 1, systemTemperatureK: 150, components: [], seed: 1 },
);
const cube = (name: string, fwhmDeg: number, step: number, sizeBytes: number) =>
  ({ name, version: 1, kind: "hi-cube", sha256: "ab".repeat(32), sizeBytes, header: { resolution: { fwhmDeg }, grid: { dlDeg: step, dbDeg: step } } }) as InstalledPack;
const PACK = cube("hi4pi-sky", 2.5, 1, 44_700_000);
const FINE = cube("hi4pi-sky-fine", 0.5, 0.25, 710_000_000);
const OTHER = { ...PACK, name: "other", kind: "something-else" } as InstalledPack;

describe("suggestions of a reference direction", () => {
  it("are wanted in tracking mode, until the recording is flagged as a reference", () => {
    expect(wantsSuggestion(FORM)).toBe(false);
    expect(wantsSuggestion({ ...FORM, mode: "tracking" })).toBe(true);
    expect(wantsSuggestion({ ...FORM, mode: "tracking", reference: "on" })).toBe(false);
  });

  it("use the chosen sky pack, else the installed pack recommended for the dish", () => {
    expect(suggestionPack({ ...FORM, sky: skyChoice(FINE) }, [OTHER, FINE, PACK], 4)).toBe(FINE);
    expect(suggestionPack(FORM, [OTHER, FINE, PACK], 4)).toBe(PACK);
    expect(suggestionPack(FORM, [OTHER, PACK, FINE], 10)).toBe(FINE);
    expect(suggestionPack(FORM, [OTHER], 4)).toBeUndefined();
  });

  it("build the request from the form and the saved dish diameter, with the rest frequency in Hz", () => {
    const built = suggestRequest(FORM, 4, PACK, 45, 1_796_688_000);
    if (!("request" in built)) throw new Error(built.error);
    const { restHz, ...rest } = built.request;
    expect(restHz).toBeCloseTo(1_420_405_751.768, 3);
    expect(rest).toEqual({
      pack: "hi4pi-sky",
      site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
      unixS: 1_796_688_000,
      targetElevationDeg: 45,
      dishDiameterM: 4,
    });
  });

  it("refuse numbers that are missing or outside the dish and receiver limits", () => {
    const error = (changes: Partial<typeof FORM>, dishDiameterM = 4) => {
      const built = suggestRequest({ ...FORM, ...changes }, dishDiameterM, PACK, 45, 0);
      return "error" in built ? built.error : null;
    };
    expect(error({ latitude: "x" })).toContain("as numbers");
    expect(error({}, 0.2)).toContain("between 0.3 and 100 meters");
    expect(error({}, 101)).toContain("between 0.3 and 100 meters");
    expect(error({ restFrequency: "3000" })).toContain("24 MHz to 2.2 GHz");
    expect(error({ restFrequency: "10" })).toContain("24 MHz to 2.2 GHz");
    expect(error({ restFrequency: "24" }, 100)).toBeNull();
  });

  it("have a key that follows the target's elevation, so a new target is not searched with the old elevation", () => {
    const form = { ...FORM, mode: "tracking", targetLon: "30", targetLat: "0" };
    const key = (f: typeof form, el: number | null, dishDiameterM = 4) => suggestionKey(f, dishDiameterM, PACK, el, null);
    expect(key(form, null)).not.toBe(key(form, 40.2));
    expect(key(form, 40.2)).toBe(key(form, 39.8));
    expect(key(form, 40.2)).not.toBe(key(form, 52));
    expect(key({ ...form, targetLon: "80" }, 40.2)).not.toBe(key(form, 40.2));
    expect(key({ ...form, reference: "on" }, 40.2)).not.toBe(key(form, 40.2));
    expect(key(form, 40.2, 10)).not.toBe(key(form, 40.2));
  });
});
