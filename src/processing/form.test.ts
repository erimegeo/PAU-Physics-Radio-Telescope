import { describe, expect, it } from "vitest";
import file from "../../src-tauri/tests/fixtures/processing-file.json";
import type { InstalledPack } from "../packs/api";
import type { ProcessRequest } from "./api";
import { DEFAULT_PARAMS } from "./api";
import {
  buildRequest,
  CONSTANTS,
  defaultPack,
  errorStep,
  formatRanges,
  formFromRequest,
  initialForm,
  NUMBER_MESSAGE,
  parseRanges,
  targetOf,
  type ProcessingForm,
  type RequestContext,
} from "./form";

const COUNTS: Record<string, number> = { on: 600, sky: 600, hot: 60, cold: 60 };
const TRACKING: RequestContext = { id: "on", mode: "tracking", count: (id) => COUNTS[id] };
const FIXED: RequestContext = { ...TRACKING, mode: "fixed" };
const SKY: Partial<ProcessingForm> = { referenceKind: "sky", referenceId: "sky" };

function build(patch: Partial<ProcessingForm>, context = TRACKING, pack = "hi4pi-sky") {
  return buildRequest({ ...initialForm(600, pack), ...patch }, context);
}

describe("defaultPack", () => {
  it("is the installed pack recommended for the recording's dish", () => {
    const cube = (name: string, fwhmDeg: number, step: number, sizeBytes: number) =>
      ({ name, kind: "hi-cube", sizeBytes, header: { resolution: { fwhmDeg }, grid: { dlDeg: step, dbDeg: step } } }) as InstalledPack;
    const [sky, fine] = [cube("hi4pi-sky", 2.5, 1, 44_700_000), cube("hi4pi-sky-fine", 0.5, 0.25, 710_000_000)];
    expect(defaultPack([fine, sky], 4)).toBe("hi4pi-sky");
    expect(defaultPack([fine, sky], 10)).toBe("hi4pi-sky-fine");
    expect(defaultPack([], 10)).toBe("");
  });
});

describe("initialForm", () => {
  it("takes the whole file as ON, chooses no reference and fits to the pack when there is one", () => {
    const form = initialForm(600, "hi4pi-sky");
    expect(form.onRanges).toEqual([[0, 600]]);
    expect(form.referenceKind).toBe("");
    expect([form.calibration, form.lineWindow, form.constants]).toEqual(["fit", "auto", "iau"]);
    expect([form.maskK, form.maskWindow, form.eta, form.baselineDegree, form.smoothing]).toEqual(["5", "61", "0.7", "1", "2.5"]);
    expect([form.tHot, form.tCold]).toEqual(["290", "10"]);
    const bare = initialForm(600, "");
    expect([bare.calibration, bare.lineWindow, bare.pack]).toEqual(["manual", "manual", ""]);
  });

  it("starts eta from the efficiency recorded with the observation", () => {
    expect(initialForm(600, "", 0.62).eta).toBe("0.62");
  });
});

describe("buildRequest", () => {
  it("asks for a reference before anything is sent", () => {
    const { request, errors } = build({});
    expect(request).toBeNull();
    expect(errors).toEqual({ referenceKind: "Choose a reference." });
  });

  it("sends the defaults with a sky reference over the whole other recording", () => {
    const { request, errors } = build(SKY);
    expect(errors).toEqual({});
    expect(request).toEqual({
      id: "on",
      onRanges: [[0, 600]],
      target: null,
      reference: { kind: "sky", id: "sky", ranges: [[0, 600]] },
      calibration: { kind: "fit" },
      pack: "hi4pi-sky",
      params: DEFAULT_PARAMS,
    } satisfies ProcessRequest);
  });

  it("builds a load reference, a same-recording reference, manual and Y-factor calibrations and the Reid constants", () => {
    const load = build({ referenceKind: "load", referenceId: "sky", referenceRanges: "0-100, 200–300", loadTSys: "" }).request;
    expect(load?.reference).toEqual({ kind: "load", id: "sky", ranges: [[0, 100], [200, 300]], tSysLoadK: null });
    expect(build({ referenceKind: "load", referenceId: "sky", loadTSys: "370", calibration: "manual", tSys: "150" }).request?.reference).toMatchObject({ tSysLoadK: 370 });
    // The fit finds the scale itself: a typed value, even an unreadable one, is not sent.
    for (const loadTSys of ["370", "x"]) {
      const fit = build({ referenceKind: "load", referenceId: "sky", loadTSys, calibration: "fit" });
      expect([fit.request?.reference, fit.errors.loadTSys]).toEqual([{ kind: "load", id: "sky", ranges: [[0, 600]], tSysLoadK: null }, undefined]);
    }
    expect(build({ referenceKind: "same", sameRanges: [[500, 600]], onRanges: [[0, 400]] }).request?.reference).toEqual({ kind: "same", ranges: [[500, 600]] });
    expect(build({ ...SKY, calibration: "manual", tSys: "150" }).request?.calibration).toEqual({ kind: "manual", tSysK: 150 });
    const y = build({ ...SKY, calibration: "yFactor", hotId: "hot", coldId: "cold", coldRanges: "10–60" }).request?.calibration;
    expect(y).toEqual({ kind: "yFactor", hot: { id: "hot", ranges: [[0, 60]] }, cold: { id: "cold", ranges: [[10, 60]] }, tHotK: 290, tColdK: 10 });
    const reid = build({ ...SKY, constants: "reid", lineWindow: "manual", vMin: "-60", vMax: "140", smoothing: "0" }).request?.params;
    expect(reid).toMatchObject({ r0Kpc: 8.15, v0Kms: 236, lineWindowKms: [-60, 140], tangentSmoothingKms: 0 });
  });

  it("places each problem on its field", () => {
    const { request, errors } = build({
      ...SKY,
      maskK: "0",
      maskWindow: "60",
      eta: "1.2",
      baselineDegree: "4",
      lineWindow: "manual",
      vMin: "10",
      vMax: "-10",
      smoothing: "-1",
      calibration: "manual",
      tSys: "",
      referenceRanges: "0–700",
    });
    expect(request).toBeNull();
    expect(errors).toEqual({
      maskK: "Enter a threshold above 0.",
      maskWindow: "Enter an odd whole number of spectra.",
      eta: "Enter a value above 0 and at most 1.",
      baselineDegree: "Choose a degree from 0 to 3.",
      vMax: "The upper edge must be above the lower edge.",
      smoothing: "Enter 0 or more km/s.",
      tSys: NUMBER_MESSAGE,
      referenceRanges: "Each range needs from < to ≤ 600 (the recording's spectra).",
    });
  });

  it("needs a pack to fit or to find the line window, a drawn range, and a local recording", () => {
    // The pack was removed after "fit" and "from the sky model" were chosen.
    expect(build({ ...SKY, calibration: "fit", lineWindow: "auto" }, TRACKING, "").errors).toEqual({
      calibration: "Fitting to the sky model needs a data pack; choose one in Sky model.",
      lineWindow: "Without a data pack, enter the line window by hand.",
    });
    expect(build(SKY, TRACKING, "").errors).toEqual({ tSys: NUMBER_MESSAGE, vMin: NUMBER_MESSAGE, vMax: NUMBER_MESSAGE });
    expect(build({ referenceKind: "same" }).errors).toEqual({ sameRanges: "Add a reference range on the waterfall." });
    expect(build({ ...SKY, onRanges: [] }).errors).toEqual({ onRanges: "Add an ON range on the waterfall." });
    expect(build({ referenceKind: "sky", referenceId: "gone" }).errors).toEqual({ referenceId: "Choose the sky reference recording." });
  });

  it("sends a target only for a drift recording", () => {
    const target = { ...SKY, targetL: "30", targetB: "0" };
    expect(build(target, FIXED).request?.target).toEqual({ lDeg: 30, bDeg: 0 });
    expect(build(target, TRACKING).request?.target).toBeNull();
    expect(build({ ...SKY, targetL: "30", targetB: "95" }, FIXED).errors).toEqual({ targetB: "b must be between −90° and 90°." });
    expect(build({ ...SKY, targetL: "30" }, FIXED).errors).toEqual({ targetB: NUMBER_MESSAGE });
    expect(targetOf({ ...initialForm(600, ""), targetL: "30", targetB: "0" }, "fixed")).toEqual({ lDeg: 30, bDeg: 0 });
    expect(targetOf({ ...initialForm(600, ""), targetL: "30", targetB: "" }, "fixed")).toBeNull();
  });
});

describe("ranges as text", () => {
  it("parses, sorts and checks ranges, and writes the whole recording as empty text", () => {
    expect(parseRanges("", 600)).toEqual({ ranges: [[0, 600]] });
    expect(parseRanges(" 400 – 600 , 0-300", 600)).toEqual({ ranges: [[0, 300], [400, 600]] });
    expect(parseRanges("0-300, 200-400", 600)).toEqual({ error: "The ranges overlap; select each spectrum once." });
    expect(parseRanges("300-300", 600)).toHaveProperty("error");
    expect(parseRanges("a-b", 600)).toEqual({ error: "Write the spectra as from–to, for example 0–300, 400–600." });
    expect(formatRanges([[0, 600]], 600)).toBe("");
    expect(formatRanges([[0, 300], [400, 600]], 600)).toBe("0–300, 400–600");
    expect(formatRanges([[0, 600]], undefined)).toBe("0–600");
  });
});

describe("formFromRequest", () => {
  it("restores a stored request so that it builds again unchanged", () => {
    const stored = file.request as ProcessRequest;
    const count = (id: string) => ({ "44444444-4444-4444-8444-444444444444": 600, "55555555-5555-4555-8555-555555555555": 60, "66666666-6666-4666-8666-666666666666": 60 })[id];
    const form = formFromRequest(stored, count);
    expect([form.referenceRanges, form.hotRanges, form.lineWindow, form.targetL]).toEqual(["0–300, 400–600", "", "manual", "30"]);
    expect(buildRequest(form, { id: stored.id, mode: "fixed", count })).toEqual({ request: stored, errors: {} });
  });

  it("recognises the Reid constants and the other reference kinds", () => {
    const stored = file.request as ProcessRequest;
    const reid = { ...stored, params: { ...stored.params, r0Kpc: CONSTANTS.reid.r0Kpc, v0Kms: CONSTANTS.reid.v0Kms } };
    expect(formFromRequest(reid, () => 600).constants).toBe("reid");
    const same = formFromRequest({ ...stored, reference: { kind: "same", ranges: [[0, 10]] }, calibration: { kind: "manual", tSysK: 150 } }, () => 600);
    expect([same.referenceKind, same.sameRanges, same.tSys]).toEqual(["same", [[0, 10]], "150"]);
    const load = formFromRequest({ ...stored, reference: { kind: "load", id: "x", ranges: [[0, 5]], tSysLoadK: 370 } }, () => 5);
    expect([load.referenceKind, load.referenceRanges, load.loadTSys]).toEqual(["load", "", "370"]);
  });
});

describe("errorStep", () => {
  it("places the pipeline's messages next to the step they concern", () => {
    const cases: [string, ReturnType<typeof errorStep>][] = [
      ["Fitting to the reference model needs an installed data pack.", "calibration"],
      ["The Y factor (0.9000) gives no positive receiver temperature; the hot load must give more power than the cold sky.", "calibration"],
      ["Insufficient data: the hot and cold recordings share no unflagged channel outside the line window.", "calibration"],
      ["Insufficient data: the line window holds no unflagged data in the common velocity range.", "baseline"],
      ["Enter a line window: no data pack is selected to find it.", "baseline"],
      ["The tangent smoothing width must be zero or more km/s.", "tangent"],
      ["The beam efficiency η must be greater than 0 and at most 1.", "sky"],
      ['Data pack "hi4pi-sky" is not installed.', "sky"],
      ["The mask window must be an odd number of spectra.", "flagging"],
      ["Insufficient data: every channel of the ON selection is flagged.", "flagging"],
      ["The reference selection ranges 0..10 and 5..20 overlap; select each spectrum once.", "target"],
      ["No selected ON spectrum points within 1.85° (half the beam width) of the target l = 30.00°, b = 0.00°.", "target"],
      ["Processing stopped unexpectedly: panic", null],
    ];
    for (const [message, step] of cases) expect(errorStep(message), message).toBe(step);
  });
});
