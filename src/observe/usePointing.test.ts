import { describe, expect, it } from "vitest";
import type { SyntheticParams } from "../lib/observation";
import type { PointingInfo, Settings } from "./api";
import { initialForm } from "./liveForm";
import { meridianAzimuthDeg, pointingNotes, pointingRequests } from "./usePointing";

const SETTINGS: Settings = {
  site: { latitudeDeg: 37.78, longitudeDeg: 29.09, heightM: 350 },
  hardware: { dish: "", dishDiameterM: 4, fOverD: 0.4, surfaceRmsMm: 8, apertureEfficiency: 0.55, mainBeamEfficiency: 0.7, feed: "", lna: "", sdr: "", gain: "" },
  deviceName: "",
};
const DEFAULTS = {
  centerFrequencyHz: 1_420_405_000,
  sampleRateHz: 2_400_000,
  channels: 2048,
  integrationS: 1,
  systemTemperatureK: 150,
  components: [],
  seed: 1,
} satisfies SyntheticParams;
const FORM = initialForm(SETTINGS, DEFAULTS);
const SITE = SETTINGS.site;

function info(overrides: Partial<PointingInfo> & { decDeg?: number } = {}): PointingInfo {
  const { decDeg = 0, ...rest } = overrides;
  return {
    lstDeg: 100,
    current: { azDeg: 180, elDeg: 50, lDeg: 30, bDeg: 0, raDeg: 280, decDeg },
    sunSeparationDeg: 90,
    belowHorizon: false,
    transit: { unixS: 1_796_600_000, elevationDeg: 49.6 },
    lsrCorrectionKms: 12.3,
    ...rest,
  };
}

describe("pointingRequests", () => {
  it("asks for the dish direction only in fixed mode without a target", () => {
    expect(pointingRequests(FORM)).toEqual({
      dish: { site: SITE, mode: "fixed", azimuthDeg: 180, elevationDeg: 45, target: null },
      target: null,
    });
  });

  it("adds a separate target request in fixed mode, for its transit", () => {
    const requests = pointingRequests({ ...FORM, targetLon: "30", targetLat: "0" });
    expect(requests).toMatchObject({
      dish: { mode: "fixed", target: null },
      target: { mode: "tracking", target: { frame: "galactic", lonDeg: 30, latDeg: 0 } },
    });
  });

  it("uses one tracking request when tracking", () => {
    const requests = pointingRequests({ ...FORM, mode: "tracking", targetFrame: "equatorial", targetLon: "299.87", targetLat: "40.73" });
    expect(requests).toMatchObject({ dish: { mode: "tracking", target: { frame: "equatorial", lonDeg: 299.87, latDeg: 40.73 } }, target: null });
  });

  it("explains what is missing instead of sending a request", () => {
    expect(pointingRequests({ ...FORM, mode: "tracking" })).toEqual({ error: "Enter the target coordinates to track it." });
    expect(pointingRequests({ ...FORM, targetLon: "30", targetLat: "x" })).toEqual({ error: "Enter the target coordinates as numbers." });
    expect(pointingRequests({ ...FORM, latitude: "" })).toEqual({ error: "Enter the site latitude, longitude and height in More settings." });
    expect(pointingRequests({ ...FORM, azimuth: "south" })).toEqual({ error: "Enter the azimuth and elevation as numbers." });
  });
});

describe("pointingNotes", () => {
  const lat = SITE.latitudeDeg;

  it("says nothing for a target that rises and sets", () => {
    expect(pointingNotes(info(), lat)).toEqual([]);
    expect(pointingNotes(null, lat)).toEqual([]);
  });

  it("reports a target that never rises, without calling it an error", () => {
    expect(pointingNotes(info({ decDeg: -70, transit: null, belowHorizon: true }), lat)).toEqual(["Never rises from this site."]);
  });

  it("reports a target below the horizon now", () => {
    expect(pointingNotes(info({ belowHorizon: true }), lat)).toEqual(["Below the horizon now."]);
  });

  it("reports circumpolar and near-pole targets", () => {
    expect(pointingNotes(info({ decDeg: 60 }), lat)).toEqual(["Circumpolar: never sets from this site."]);
    expect(pointingNotes(info({ decDeg: 87 }), lat)).toEqual([
      "Circumpolar: never sets from this site.",
      "Near the celestial pole: it stays at almost the same azimuth and elevation.",
    ]);
    // From the southern hemisphere the south pole is the circumpolar one.
    expect(pointingNotes(info({ decDeg: -60 }), -37)).toEqual(["Circumpolar: never sets from this site."]);
    expect(pointingNotes(info({ decDeg: 60 }), -37)).toEqual([]);
  });
});

describe("meridianAzimuthDeg", () => {
  it("is south for targets culminating south of the zenith and north otherwise", () => {
    expect(meridianAzimuthDeg(-28.9, 37.78)).toBe(180);
    expect(meridianAzimuthDeg(58.8, 37.78)).toBe(0);
    expect(meridianAzimuthDeg(-60, -37)).toBe(180);
    expect(meridianAzimuthDeg(-20, -37)).toBe(0);
  });
});
