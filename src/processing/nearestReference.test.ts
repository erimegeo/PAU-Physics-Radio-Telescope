import { describe, expect, it } from "vitest";
import { nearestReferences, type RecordingInfo } from "./nearestReference";

const FORMAT = { centerFrequencyHz: 1_420_405_000, sampleRateHz: 2_400_000, channels: 2048, integrationS: 1, unit: "kelvin" as const };

function rec(id: string, startedAt: string, extra: Partial<RecordingInfo> = {}): RecordingInfo {
  return { id, startedAt, format: FORMAT, reference: false, ...extra };
}

const ON = rec("on", "2026-12-08T12:00:00Z");

describe("nearestReferences", () => {
  it("puts reference recordings first, then orders by distance in start time, before or after", () => {
    const list = [
      rec("near-plain", "2026-12-08T12:01:00Z"),
      rec("far-ref", "2026-12-08T09:00:00Z", { reference: true }),
      rec("before-plain", "2026-12-08T11:58:00Z"),
      rec("near-ref", "2026-12-08T12:20:00Z", { reference: true }),
      ON,
    ];
    const { candidates, incompatible } = nearestReferences(ON, list);
    expect(candidates.map((c) => c.meta.id)).toEqual(["near-ref", "far-ref", "near-plain", "before-plain"]);
    expect(candidates.map((c) => c.offsetS)).toEqual([1200, 10800, 60, 120]);
    expect(candidates.map((c) => c.reference)).toEqual([true, true, false, false]);
    expect(incompatible).toEqual([]);
  });

  it("lists recordings of another band or integration as incompatible, with every reason", () => {
    const other = rec("other", "2026-12-08T12:01:00Z", {
      reference: true,
      format: { ...FORMAT, centerFrequencyHz: 1_420_000_000, channels: 1024, sampleRateHz: 2_048_000, integrationS: 2 },
    });
    const slow = rec("slow", "2026-12-08T12:02:00Z", { format: { ...FORMAT, integrationS: 0.5 } });
    const { candidates, incompatible } = nearestReferences(ON, [other, slow, rec("ok", "2026-12-08T13:00:00Z")]);
    expect(candidates.map((c) => c.meta.id)).toEqual(["ok"]);
    expect(incompatible.map((i) => i.meta.id)).toEqual(["other", "slow"]);
    expect(incompatible[0].reasons).toEqual([
      "Centre frequency 1420 MHz, not 1420.405 MHz.",
      "1024 channels, not 2048.",
      "Sample rate 2.048 MHz, not 2.4 MHz.",
      "Integration 2 s, not 1 s.",
    ]);
    expect(incompatible[1].reasons).toEqual(["Integration 0.5 s, not 1 s."]);
  });

  it("sorts an unreadable start time last and breaks ties by ID", () => {
    const list = [
      rec("b", "2026-12-08T12:05:00Z"),
      rec("a", "2026-12-08T11:55:00Z"),
      rec("bad", "not a date"),
      rec("c", "2026-12-08T12:30:00Z"),
    ];
    const { candidates } = nearestReferences(ON, list);
    expect(candidates.map((c) => c.meta.id)).toEqual(["a", "b", "c", "bad"]);
    expect(candidates[3].offsetS).toBeNull();
  });

  it("never offers the ON recording itself", () => {
    expect(nearestReferences(ON, [ON]).candidates).toEqual([]);
  });
});
