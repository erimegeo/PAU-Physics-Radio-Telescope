import { describe, expect, it } from "vitest";
import type { PackHeader } from "./api";
import { beamFwhmDeg, maxDishDiameterM, packServesDish, recommendPack } from "./suitability";

const header = (fwhmDeg: number, step: number) => ({ resolution: { fwhmDeg }, grid: { dlDeg: step, dbDeg: -step } }) as unknown as PackHeader;
const SKY = { name: "hi4pi-sky", kind: "hi-cube", header: header(2.5, 1), sizeBytes: 44_700_000 };
const FINE = { name: "hi4pi-sky-fine", kind: "hi-cube", header: header(0.5, 0.25), sizeBytes: 710_000_000 };
const FULL = { name: "hi4pi-sky-full", kind: "hi-cube", header: header(0.27, 0.125), sizeBytes: 2_850_000_000 };

describe("pack suitability", () => {
  it("gives the beam of a 4 m dish at 21 cm as rt-core does", () => {
    expect(beamFwhmDeg(4)).toBeCloseTo(3.69357, 4);
  });

  it("gives the largest dish each pack serves", () => {
    expect(maxDishDiameterM(SKY.header)).toBeCloseTo(4.3, 1);
    expect(maxDishDiameterM(FINE.header)).toBeCloseTo(19.13, 1);
    expect(maxDishDiameterM(FULL.header)).toBeCloseTo(36.99, 1);
  });

  it("serves a dish up to that diameter", () => {
    expect(packServesDish(SKY.header, 4.29)).toBe(true);
    expect(packServesDish(SKY.header, 4.31)).toBe(false);
    expect(packServesDish(FINE.header, 10)).toBe(true);
  });

  it("recommends the smallest pack that serves, else the finest with a warning", () => {
    const packs = [FULL, SKY, FINE];
    expect(recommendPack(packs, 4)).toEqual({ pack: SKY, serves: true });
    expect(recommendPack(packs, 10)).toEqual({ pack: FINE, serves: true });
    expect(recommendPack(packs, 30)).toEqual({ pack: FULL, serves: true });
    expect(recommendPack(packs, 50)).toEqual({ pack: FULL, serves: false });
  });

  it("recommends HI cubes only, and nothing without one", () => {
    const catalog = { name: "x-cat", kind: "catalog", header: {} as PackHeader, sizeBytes: 1 };
    expect(recommendPack([catalog, SKY], 4)?.pack).toBe(SKY);
    expect(recommendPack([catalog], 4)).toBeNull();
    expect(recommendPack([], 4)).toBeNull();
    // An HI cube without a usable header serves no dish and is never the closest either.
    expect(recommendPack([{ ...SKY, header: {} as PackHeader }, FINE], 50)?.pack).toBe(FINE);
    expect(recommendPack([{ ...SKY, header: {} as PackHeader }], 4)).toBeNull();
  });
});
