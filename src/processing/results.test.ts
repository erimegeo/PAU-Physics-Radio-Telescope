import { describe, expect, it, vi } from "vitest";
import { RUN } from "./fixtures";
import type { Run } from "./plotData";
import { resultRows } from "./results";
import { LatestRunner } from "./runner";
import { flaggedCounts } from "./useRecording";

describe("resultRows", () => {
  it("gives every result with its unit and the agreed decimals", () => {
    expect(resultRows(RUN)).toEqual([
      ["Terminal velocity v_t", "110.0 km/s"],
      ["Edge fit rms", "0.13 K"],
      ["Threshold crossing (for comparison)", "128.5 km/s at 1.00 K"],
      ["Smoothing", "2.5 km/s"],
      ["R", "4.25 kpc"],
      ["V(R)", "220.0 km/s"],
      ["R0, V0", "8.5 kpc, 220 km/s (IAU)"],
      ["Mean l, b", "30.00°, 0.25°"],
      ["rms of T_B (outside the line window)", "0.50 K"],
      ["rms of residual (T_B − model, line window)", "0.43 K"],
      ["Expected rms (radiometer, T_B)", "0.48 K"],
      ["Flagged", "12.50 %"],
      ["T_sys", "150.00 K"],
      ["T_rx", "140.00 K"],
      ["Data pack", "hi4pi-sky v1, 10.00° resolution"],
    ]);
  });

  it("leaves out the tangent and T_rx when there are none and names the load's system temperature", () => {
    const result = { ...RUN.response.result, tangent: null, tRxK: null };
    // No pack: no residual against a model.
    const run: Run = {
      ...RUN,
      request: { ...RUN.request, reference: { kind: "load", id: "x", ranges: [[0, 1]], tSysLoadK: null } },
      response: { ...RUN.response, result, sky: null, residualRmsK: null },
    };
    const labels = resultRows(run).map(([label]) => label);
    expect(labels).not.toContain("Terminal velocity v_t");
    expect(labels).not.toContain("Threshold crossing (for comparison)");
    expect(labels).not.toContain("T_rx");
    expect(labels).toContain("T_sys on the load");
    expect(labels).not.toContain("rms of residual (T_B − model, line window)");
    expect(resultRows(run).at(-1)).toEqual(["Data pack", "None"]);
  });
});

describe("resultRows constants", () => {
  it("names the constants R and V were computed with, and their preset", () => {
    const constants = (r0Kpc: number, v0Kms: number) =>
      resultRows({ ...RUN, request: { ...RUN.request, params: { ...RUN.request.params, r0Kpc, v0Kms } } }).find(([label]) => label === "R0, V0")?.[1];
    expect([constants(8.15, 236), constants(8, 230)]).toEqual(["8.15 kpc, 236 km/s (Reid et al. 2019)", "8 kpc, 230 km/s"]);
  });
});

describe("resultRows smoothing", () => {
  it("gives the span the boxcar averaged, or the requested width for an older file", () => {
    const smoothing = (smoothingSpanKms: number) =>
      resultRows({ ...RUN, response: { ...RUN.response, result: { ...RUN.response.result, smoothingSpanKms } } }).find(([label]) => label === "Smoothing")?.[1];
    expect([smoothing(2.7), smoothing(0)]).toEqual(["2.7 km/s", "2.5 km/s"]);
  });
});

describe("LatestRunner", () => {
  it("runs the newest input after the quiet time, one at a time, and drops a superseded result", async () => {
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
      expect(run.mock.calls).toEqual([[2]]);

      // While 2 runs, 3 and then 4 fall due: they wait, the newer replacing the older.
      runner.submit(3, done);
      await vi.advanceTimersByTimeAsync(150);
      runner.submit(4, done);
      await vi.advanceTimersByTimeAsync(150);
      expect(run).toHaveBeenCalledTimes(1);
      // 2 returns after newer submits: its result is dropped and 4 starts.
      pending[0].resolve("two");
      await vi.advanceTimersByTimeAsync(0);
      expect(run.mock.calls).toEqual([[2], [4]]);
      pending[1].resolve("four");
      await vi.advanceTimersByTimeAsync(0);
      expect(done.mock.calls).toEqual([[{ ok: true, value: "four" }]]);

      // Cancel drops the running result and the waiting input.
      runner.submit(5, done);
      await vi.advanceTimersByTimeAsync(150);
      runner.submit(6, done);
      await vi.advanceTimersByTimeAsync(150);
      runner.cancel();
      pending[2].resolve("five");
      await vi.advanceTimersByTimeAsync(500);
      expect(run.mock.calls).toEqual([[2], [4], [5]]);
      expect(done).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on after a callback that throws, and reports a run that throws at once", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const run = vi.fn((input: number) => {
        if (input === 2) throw new Error("bad input");
        return Promise.resolve(input * 10);
      });
      const runner = new LatestRunner(run, 0);
      const failure = new Error("callback failed");
      await new Promise<void>((resolve) =>
        runner.submit(1, () => {
          resolve();
          throw failure;
        }),
      );
      expect(errors).toHaveBeenCalledWith(failure);
      expect(await new Promise((resolve) => runner.submit(2, resolve))).toEqual({ ok: false, error: new Error("bad input") });
      expect(await new Promise((resolve) => runner.submit(3, resolve))).toEqual({ ok: true, value: 30 });
    } finally {
      errors.mockRestore();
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
