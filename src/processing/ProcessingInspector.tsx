/**
 * Right panel of the processing screen: the steps in pipeline order, each with its own parameters and
 * the pipeline's message when it concerns that step, then the results.
 */

import type { ReactNode } from "react";
import { SelectField, TextField } from "../components/Field";
import { HelpTip } from "../components/HelpTip";
import { InspectorSection } from "../components/InspectorSection";
import { displayName } from "../components/ObservationDetail";
import { Readout } from "../components/Readout";
import { formatDateTime, formatDuration, formatNumber } from "../lib/format";
import { sourceLabel, type ObservationMeta } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import { CONSTANTS, FIELD_STEP, type FormErrors, type FormKey, type ProcessingForm, type ReferenceKind, type Step } from "./form";
import { nearestReferences } from "./nearestReference";
import type { Run } from "./plotData";
import { ProcessingResults } from "./ProcessingResults";
import { NO_REFERENCE_ROOM } from "./ranges";
import { degrees, kms } from "./results";

/** The same-recording reference suggested from the data pack. */
export type SuggestionState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string };

const REFERENCE_OPTIONS: { value: ReferenceKind; label: string }[] = [
  { value: "", label: "Choose a reference" },
  { value: "sky", label: "Sky position" },
  { value: "load", label: "Load" },
  { value: "same", label: "Same recording" },
];
const DEGREE_OPTIONS = ["0", "1", "2", "3"].map((value) => ({ value, label: value === "1" ? "1 (linear)" : value }));

type Props = {
  form: ProcessingForm;
  update: (patch: Partial<ProcessingForm>) => void;
  errors: FormErrors;
  meta: ObservationMeta;
  /** Observations on this computer, for the reference and Y-factor pickers. */
  locals: ObservationMeta[];
  packs: InstalledPack[];
  run: Run | null;
  /** Message of the last failed run, with the step it concerns (`null`: the top of the panel). */
  runError: { message: string; step: Step | null } | null;
  suggestion: SuggestionState;
  onSuggest: () => void;
  /** A reference range fits beside the ON ranges. */
  referenceRoom: boolean;
};

export function ProcessingInspector({ form, update, errors, meta, locals, packs, run, runError, suggestion, onSuggest, referenceRoom }: Props) {
  const field = (key: FormKey) => ({ value: String(form[key]), onChange: (value: string) => update({ [key]: value }), error: errors[key] });
  const hiCubes = packs.filter((pack) => pack.kind === "hi-cube");
  const fixed = meta.pointing.mode === "fixed";
  const { candidates, incompatible } = nearestReferences(meta, locals);
  const recordingOptions = [
    { value: "", label: "Choose a recording" },
    ...candidates.map(({ meta: m, reference }) => ({ value: m.id, label: recordingLabel(m, reference) })),
    ...incompatible.map(({ meta: m, reasons }) => ({ value: m.id, label: `${recordingLabel(m, false)}: ${reasons.join(" ")}`, disabled: true })),
  ];
  const count = (id: string) => locals.find((m) => m.id === id)?.spectrumCount;
  const spectraHint = (id: string) => {
    const n = count(id);
    return n === undefined ? undefined : `From–to of its ${n} spectra, end excluded; empty for all.`;
  };
  const stepError = (step: Step) => (runError?.step === step ? runError.message : null);
  const hasError = (step: Step) => stepError(step) !== null || (Object.keys(errors) as FormKey[]).some((key) => FIELD_STEP[key] === step && key !== "referenceKind");
  const section = (step: Step, title: string, open: boolean, children: ReactNode, help?: ReactNode) => (
    <InspectorSection key={step} title={title} defaultOpen={open} reveal={hasError(step)}>
      {help && <div className="section-help">{help}</div>}
      {children}
      {stepError(step) && (
        <p className="field-error" role="alert">
          {stepError(step)}
        </p>
      )}
    </InspectorSection>
  );
  const chooseReference = (kind: ReferenceKind) => {
    // A sky or load reference starts from the nearest suitable recording.
    const first = kind === "sky" || kind === "load" ? (form.referenceId || candidates[0]?.meta.id || "") : form.referenceId;
    update({ referenceKind: kind, referenceId: first });
  };
  const response = run?.response;

  return (
    <>
      {runError && runError.step === null && (
        <p className="banner error inspector-banner" role="alert">
          {runError.message}
        </p>
      )}

      {section(
        "target",
        "Target and reference",
        true,
        <>
          <Readout
            rows={[
              ["Source", sourceLabel(meta.source, meta.synthetic?.sky)],
              ["ON direction", response ? `l ${degrees(response.direction.lDeg)}, b ${degrees(response.direction.bDeg)}` : "—"],
              ...(response?.referenceDirection
                ? [["Reference direction", `l ${degrees(response.referenceDirection.lDeg)}, b ${degrees(response.referenceDirection.bDeg)}`] as [string, string]]
                : []),
            ]}
          />
          {fixed && (
            <>
              <div className="inspector-pair">
                <TextField id="processing-target-l" label="Target l" kind="decimal" unit="°" {...field("targetL")} />
                <TextField id="processing-target-b" label="Target b" kind="decimal" unit="°" {...field("targetB")} />
              </div>
              <p className="field-hint">Keeps the drift spectra within half the beam of the target; empty for the ranges as drawn.</p>
            </>
          )}
          {errors.onRanges && <p className="field-error">{errors.onRanges}</p>}
          <SelectField
            id="processing-reference"
            label="Reference"
            options={REFERENCE_OPTIONS}
            value={form.referenceKind}
            onChange={(value) => chooseReference(value as ReferenceKind)}
            hint={form.referenceKind === "" ? "Choose a reference to process this observation." : undefined}
          />
          {(form.referenceKind === "sky" || form.referenceKind === "load") && (
            <>
              <SelectField id="processing-reference-id" label="Recording" options={recordingOptions} {...field("referenceId")} />
              <TextField id="processing-reference-ranges" label="Spectra" placeholder="all" hint={spectraHint(form.referenceId)} {...field("referenceRanges")} />
            </>
          )}
          {form.referenceKind === "load" && (
            <TextField
              id="processing-load-tsys"
              label="T_sys on the load (optional)"
              kind="decimal"
              unit="K"
              hint={form.calibration === "fit" ? "Not used: the fit finds the scale." : "Empty: derived from the calibration."}
              disabled={form.calibration === "fit"}
              {...field("loadTSys")}
            />
          )}
          {form.referenceKind === "same" && (
            <SameReference form={form} fixed={fixed} suggestion={suggestion} onSuggest={onSuggest} room={referenceRoom} />
          )}
        </>,
        <HelpTip label="About the target and reference">
          <p>The ON spectra are the ON ranges on the waterfall; a target (l, b), for a drift recording, keeps those whose beam centre lies within half the beam width of it.</p>
          <p>
            The reference divides out the receiver's bandpass. Sky position: a recording of a direction with little hydrogen; its pack
            profile is taken into account. Load: a recording on a 50 Ω load at the LNA input. Same recording: other spectra of this
            recording, drawn on the waterfall.
          </p>
        </HelpTip>,
      )}

      {section(
        "flagging",
        "Flagging",
        false,
        <div className="inspector-pair">
          <TextField id="processing-mask-k" label="Mask k" kind="decimal" unit="σ" {...field("maskK")} />
          <TextField id="processing-mask-window" label="Window W" kind="decimal" unit="spectra" {...field("maskWindow")} />
        </div>,
        <HelpTip label="About flagging">
          <p>
            A sample is flagged when it departs from its channel's running median over W spectra (odd) by more than k robust
            standard deviations (1.4826 · MAD, Rousseeuw and Croux 1993), and with it any spectrum whose band power does. The
            recorded interference mask is applied as well.
          </p>
        </HelpTip>,
      )}

      {section(
        "calibration",
        "Calibration",
        true,
        <>
          <SelectField
            id="processing-calibration"
            label="System temperature"
            options={[
              { value: "manual", label: "Manual T_sys" },
              { value: "yFactor", label: "Y factor" },
              { value: "fit", label: "Fit to the sky model", disabled: form.pack === "" },
            ]}
            hint={form.pack === "" ? (hiCubes.length === 0 ? "Fitting needs an HI data pack; install one on the Data packs page." : "Fitting needs a data pack chosen in Sky model.") : undefined}
            {...field("calibration")}
          />
          {form.calibration === "manual" && <TextField id="processing-tsys" label="T_sys" kind="decimal" unit="K" {...field("tSys")} />}
          {form.calibration === "yFactor" && (
            <>
              <SelectField id="processing-hot" label="Hot load recording" options={recordingOptions} {...field("hotId")} />
              <TextField id="processing-hot-ranges" label="Hot spectra" placeholder="all" hint={spectraHint(form.hotId)} {...field("hotRanges")} />
              <SelectField id="processing-cold" label="Cold sky recording" options={recordingOptions} {...field("coldId")} />
              <TextField id="processing-cold-ranges" label="Cold spectra" placeholder="all" hint={spectraHint(form.coldId)} {...field("coldRanges")} />
              <div className="inspector-pair">
                <TextField id="processing-t-hot" label="T_hot" kind="decimal" unit="K" {...field("tHot")} />
                <TextField id="processing-t-cold" label="T_cold" kind="decimal" unit="K" {...field("tCold")} />
              </div>
            </>
          )}
        </>,
        <HelpTip label="About the calibration">
          <p>
            Manual: a system temperature known from elsewhere. With a sky or same-recording reference it is the one at the reference
            position: T_A = T_sys · (P_on − P_ref)/P_ref. With a load, the one at the ON position, scaled to the load by the power ratio,
            unless T_sys on the load is entered.
          </p>
          <p>
            Y factor: Y = P_hot/P_cold from a hot load (ground or absorber) and the cold sky near the zenith; T_rx = (T_hot − Y ·
            T_cold)/(Y − 1) and T_sys = T_rx + T_cold.
          </p>
          <p>Fit: the least-squares scale that matches the profile to the data pack's profile inside the line window.</p>
        </HelpTip>,
      )}

      {section(
        "sky",
        "Sky model",
        true,
        <>
          <SelectField
            id="processing-pack"
            label="Data pack"
            options={[{ value: "", label: "None" }, ...hiCubes.map((pack) => ({ value: pack.name, label: `${pack.name} v${pack.version}` }))]}
            hint={hiCubes.length === 0 ? "Install the HI4PI pack on the Data packs page for the sky model." : undefined}
            {...field("pack")}
          />
          <TextField id="processing-eta" label="Main-beam efficiency η" kind="decimal" hint="T_B = T_A / η; 0 to 1" {...field("eta")} />
          <p className="field-hint">
            <span className="tag">U</span> Starts from the dish setting recorded with the observation (0.7 before 0.5.0), an assumed value until it is measured.
          </p>
          <Readout
            rows={[
              ["Beam FWHM (dish)", response ? degrees(response.beamFwhmDeg) : "—"],
              ...(response?.sky ? [["Model resolution", degrees(response.sky.effectiveFwhmDeg)] as [string, string]] : []),
            ]}
          />
        </>,
      )}

      {section(
        "baseline",
        "Baseline",
        true,
        <>
          <SelectField id="processing-degree" label="Polynomial degree" options={DEGREE_OPTIONS} {...field("baselineDegree")} />
          <SelectField
            id="processing-line-window"
            label="Line window"
            options={[
              { value: "auto", label: "From the sky model", disabled: form.pack === "" },
              { value: "manual", label: "Manual" },
            ]}
            {...field("lineWindow")}
          />
          {form.lineWindow === "manual" && (
            <div className="inspector-pair">
              <TextField id="processing-v-min" label="v_min" kind="decimal" unit="km/s" {...field("vMin")} />
              <TextField id="processing-v-max" label="v_max" kind="decimal" unit="km/s" {...field("vMax")} />
            </div>
          )}
          {response && form.lineWindow === "auto" && (
            <p className="field-hint">
              Used: {formatNumber(response.result.lineWindowKms[0], 1)} to {kms(response.result.lineWindowKms[1])}
            </p>
          )}
        </>,
        <HelpTip label="About the baseline">
          <p>
            After the division a slow slope can remain; a polynomial of this degree, fitted to the channels outside the line window,
            removes it. From the sky model: where the pack's T_B for these directions exceeds 0.5 K, widened by 10 km/s.
          </p>
        </HelpTip>,
      )}

      {section(
        "tangent",
        "Tangent point",
        true,
        <>
          <SelectField
            id="processing-constants"
            label="R0 and V0"
            options={(Object.keys(CONSTANTS) as (keyof typeof CONSTANTS)[]).map((value) => ({ value, label: CONSTANTS[value].label }))}
            {...field("constants")}
          />
          <TextField id="processing-smoothing" label="Smoothing for the search" kind="decimal" unit="km/s" hint="0 for none" {...field("smoothing")} />
        </>,
        <HelpTip label="About the smoothing width">
          <p>
            The threshold crossing is found on the profile smoothed to this width; on raw 0.25 km/s channels noise on the shallow line wing pushes it
            outward. It places the window of the edge fit, which runs on the unsmoothed profile and gives v_t.
          </p>
        </HelpTip>,
      )}

      <InspectorSection title="Results">{run ? <ProcessingResults run={run} /> : <p className="muted">Shown once the observation is processed.</p>}</InspectorSection>
    </>
  );
}

function recordingLabel(meta: ObservationMeta, reference: boolean): string {
  const duration = formatDuration(meta.spectrumCount * meta.format.integrationS);
  return [displayName(meta), formatDateTime(meta.startedAt), duration, ...(reference ? ["reference"] : [])].join(" · ");
}

/** Reference ranges of the ON recording: drawn on the waterfall, or suggested from the data pack (drift recordings). */
function SameReference({
  form,
  fixed,
  suggestion,
  onSuggest,
  room,
}: {
  form: ProcessingForm;
  fixed: boolean;
  suggestion: SuggestionState;
  onSuggest: () => void;
  room: boolean;
}) {
  const canSuggest = fixed && form.pack !== "";
  const count = form.sameRanges.length;
  const prompt = room
    ? `Add a reference range on the waterfall (Add reference)${canSuggest ? ", or suggest one from the data pack" : fixed ? ", or choose a data pack to have one suggested" : ""}.`
    : NO_REFERENCE_ROOM;
  return (
    <div className="helper">
      {suggestion.kind === "loading" ? (
        <p className="field-hint">Looking for the weakest hydrogen outside the ON range…</p>
      ) : suggestion.kind === "error" ? (
        <p className="field-error">{suggestion.message} Draw a reference range on the waterfall instead.</p>
      ) : (
        <p className="field-hint">{count > 0 ? `${count} reference ${count === 1 ? "range" : "ranges"} on the waterfall.` : prompt}</p>
      )}
      {canSuggest && (
        <button type="button" className="link" onClick={onSuggest} disabled={suggestion.kind === "loading"}>
          Suggest from the data pack
        </button>
      )}
    </div>
  );
}
