import { describe, expect, it, vi } from "vitest";
import { RUN } from "./fixtures";
import type { Run } from "./plotData";
import { resultRows } from "./results";
import { LatestRunner } from "./runner";
import { flaggedCounts } from "./useRecording";

describe("resultRows", () => {
  it("gives every result with its unit and the agreed decimals", () => {
    expect(resultRows(RUN)).toEqual([
      ["v_max", "110.0 km/s"],
      ["Threshold", "1.00 K (3σ, at least 1 K)"],
      ["Smoothing", "2.5 km/s"],
      ["R", "4.25 kpc"],
      ["V(R)", "220.0 km/s"],
      ["Mean l, b", "30.00°, 0.25°"],
      ["rms of T_B", "0.50 K"],
      ["Expected rms (radiometer, T_B)", "0.48 K"],
      ["Flagged", "12.50 %"],
      ["T_sys", "150.00 K"],
      ["T_rx", "140.00 K"],
      ["Data pack", "hi4pi-sky v1, 10.00° resolution"],
    ]);
  });

  it("leaves out the tangent and T_rx when there are none and names the load's system temperature", () => {
    const result = { ...RUN.response.result, tangent: null, tRxK: null };
    const run: Run = {
      ...RUN,
      request: { ...RUN.request, reference: { kind: "load", id: "x", ranges: [[0, 1]], tSysLoadK: null } },
      response: { ...RUN.response, result, sky: null },
    };
    const labels = resultRows(run).map(([label]) => label);
    expect(labels).not.toContain("v_max");
    expect(labels).not.toContain("T_rx");
    expect(labels).toContain("T_sys on the load");
    expect(resultRows(run).at(-1)).toEqual(["Data pack", "None"]);
  });
});

describe("LatestRunner", () => {
  it("runs the newest input after the quiet time and drops a superseded result", async () => {
    vi.useFakeTimers();
    try {
      const pending: { input: number; resolve: (value: string) => void }[] = [];
      const run = vi.fn((input: number) => new Promise<string>((resolve) => pending.push({ input, resolve })));
      const runner = new LatestRunner(run, 150);
      const done = vi.fn();

      runner.submit(1, done);
      await vi.advanceTimersByTimeAsync(100);
      runner.submit(2, done);
      await vi.advanceTimersByTimeAsync(149);
      expect(run).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenLastCalledWith(2);

      // A slow run is overtaken by a newer one; its result never arrives.
      runner.submit(3, done);
      await vi.advanceTimersByTimeAsync(150);
      pending[1].resolve("three");
      pending[0].resolve("two");
      await vi.advanceTimersByTimeAsync(0);
      expect(done.mock.calls).toEqual([[{ ok: true, value: "three" }]]);

      runner.submit(4, done);
      runner.cancel();
      await vi.advanceTimersByTimeAsync(500);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failure of the newest run", async () => {
    const runner = new LatestRunner(() => Promise.reject("The mask window must be an odd number of spectra."), 0);
    const outcome = await new Promise((resolve) => runner.submit(1, resolve));
    expect(outcome).toEqual({ ok: false, error: "The mask window must be an odd number of spectra." });
  });
});

describe("flaggedCounts", () => {
  it("counts the set bits of each spectrum's mask, LSB first, up to the channel count", () => {
    // 10 channels: 2 bytes per spectrum. Spectrum 0: channels 0, 1 and 9; spectrum 1: none; spectrum 2: channel 8, and bit 10 beyond the band.
    const mask = Uint8Array.from([0b11, 0b10, 0, 0, 0, 0b101]).buffer;
    expect(Array.from(flaggedCounts(mask, 10, 3) ?? [])).toEqual([3, 0, 1]);
  });

  it("has no counts for a recording without a mask or a mask of the wrong size", () => {
    expect(flaggedCounts(new ArrayBuffer(0), 10, 3)).toBeUndefined();
    expect(flaggedCounts(new ArrayBuffer(5), 10, 3)).toBeUndefined();
  });
});
