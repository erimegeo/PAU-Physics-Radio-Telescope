import { describe, expect, it } from "vitest";
import { HI_REST_HZ } from "./observation";
import { C_KMS, frequencyHz, lsrVelocityKms, velocityKms } from "./velocity";

describe("velocity", () => {
  it("is zero at the rest frequency", () => {
    expect(velocityKms(HI_REST_HZ, HI_REST_HZ)).toBe(0);
  });

  it("maps 1 km/s to about 4.738 kHz (radio convention, negative towards higher frequency)", () => {
    expect(HI_REST_HZ - frequencyHz(1, HI_REST_HZ)).toBeCloseTo(4738, 0);
    expect(velocityKms(HI_REST_HZ + 4738, HI_REST_HZ)).toBeCloseTo(-1, 3);
  });

  it("round-trips", () => {
    expect(frequencyHz(velocityKms(1.42e9, HI_REST_HZ), HI_REST_HZ)).toBeCloseTo(1.42e9, 3);
    expect(C_KMS).toBe(299792.458);
  });

  it("adds the LSR correction so that gas at rest in the LSR reads 0 km/s", () => {
    // The observer approaches the gas at 20 km/s: correction +20, and the line is seen 20 km/s blueshifted.
    const seenHz = HI_REST_HZ * (1 + 20 / C_KMS);
    expect(velocityKms(seenHz, HI_REST_HZ)).toBeCloseTo(-20, 9);
    expect(lsrVelocityKms(seenHz, HI_REST_HZ, 20)).toBeCloseTo(0, 9);
    expect(lsrVelocityKms(frequencyHz(5, HI_REST_HZ), HI_REST_HZ, -12.5)).toBeCloseTo(-7.5, 9);
  });
});
