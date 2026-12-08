import { describe, expect, it } from "vitest";
import { addBand, moveBand, outsideOf, removeBand, resizeBand, type Bands } from "./ranges";

const N = 100;
// ON 20–40 and 70–80, reference 50–60.
const BANDS: Bands = { on: [[20, 40], [70, 80]], ref: [[50, 60]] };
const ON0 = { kind: "on" as const, index: 0 };
const REF = { kind: "ref" as const, index: 0 };

describe("moveBand", () => {
  it("shifts a range and keeps its length", () => {
    expect(moveBand(BANDS, ON0, -5, N).on).toEqual([[15, 35], [70, 80]]);
    expect(moveBand(BANDS, ON0, 4.6, N).on[0]).toEqual([25, 45]);
  });

  it("stops at the ends of the recording and at its neighbours of either kind", () => {
    expect(moveBand(BANDS, ON0, -50, N).on[0]).toEqual([0, 20]);
    expect(moveBand(BANDS, ON0, 50, N).on[0]).toEqual([30, 50]);
    expect(moveBand(BANDS, REF, 50, N).ref[0]).toEqual([60, 70]);
    expect(moveBand(BANDS, { kind: "on", index: 1 }, 50, N).on[1]).toEqual([90, 100]);
  });

  it("leaves the other kind's list untouched", () => {
    expect(moveBand(BANDS, ON0, 1, N).ref).toBe(BANDS.ref);
  });
});

describe("resizeBand", () => {
  it("moves one edge, stopping at the neighbours and keeping one spectrum", () => {
    expect(resizeBand(BANDS, ON0, "start", 10, N).on[0]).toEqual([10, 40]);
    expect(resizeBand(BANDS, ON0, "start", -10, N).on[0]).toEqual([0, 40]);
    expect(resizeBand(BANDS, ON0, "end", 55, N).on[0]).toEqual([20, 50]);
    expect(resizeBand(BANDS, ON0, "start", 45, N).on[0]).toEqual([39, 40]);
    expect(resizeBand(BANDS, ON0, "end", 0, N).on[0]).toEqual([20, 21]);
    expect(resizeBand(BANDS, REF, "end", 200, N).ref[0]).toEqual([50, 70]);
  });
});

describe("addBand and removeBand", () => {
  it("adds a range in the middle of the largest gap, shortened to fit", () => {
    // Gaps: 0–20 (20), 40–50, 60–70, 80–100 (20); the first of the largest.
    const added = addBand(BANDS, "ref", N, 10);
    expect(added?.bands.ref).toEqual([[50, 60], [5, 15]]);
    expect(added?.band).toEqual({ kind: "ref", index: 1 });
    expect(addBand(BANDS, "on", N, 50)?.bands.on[2]).toEqual([0, 20]);
    expect(addBand({ on: [], ref: [] }, "on", N, 10)?.bands.on).toEqual([[45, 55]]);
  });

  it("adds nothing when the recording is covered", () => {
    expect(addBand({ on: [[0, 60]], ref: [[60, 100]] }, "on", N, 10)).toBeNull();
  });

  it("removes the chosen range", () => {
    expect(removeBand(BANDS, ON0)).toEqual({ on: [[70, 80]], ref: [[50, 60]] });
    expect(removeBand(BANDS, REF).ref).toEqual([]);
  });
});

describe("outsideOf", () => {
  it("keeps the parts of the ranges that no taken range covers", () => {
    expect(outsideOf([[0, 30], [50, 60]], [[10, 20], [55, 70]])).toEqual([[0, 10], [20, 30], [50, 55]]);
    expect(outsideOf([[10, 20]], [[0, 100]])).toEqual([]);
    expect(outsideOf([[10, 20]], [[20, 30], [0, 10]])).toEqual([[10, 20]]);
    expect(outsideOf([[10, 20]], [])).toEqual([[10, 20]]);
  });
});
