import { describe, expect, it } from "vitest";
import { HI_REST_HZ } from "./observation";
import { C_KMS, frequencyHz, velocityKms } from "./velocity";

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
});
