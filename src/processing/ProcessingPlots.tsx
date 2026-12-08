/**
 * Plot area of the processing screen: the selected stage's spectrum or the ON recording's waterfall on
 * top; below, the waterfall where the ranges are edited and the rotation curve (Task 5).
 */

import { useState, type ReactNode } from "react";
import { HelpTip } from "../components/HelpTip";
import { Key, Toggle } from "../components/PaneToggle";
import { SpectrumPlot } from "../components/SpectrumPlot";
import type { ObservationMeta } from "../lib/observation";
import { HI_REST_HZ } from "../lib/observation";
import { stageView, STAGES, type Overlay, type Overlays, type Run, type Stage } from "./plotData";
import { addBand, NO_REFERENCE_ROOM, removeBand, type Band, type Bands } from "./ranges";
import { BAND_NAMES, RangeWaterfall } from "./RangeWaterfall";
import type { RecordingRows } from "./useRecording";

export type View = "spectrum" | "waterfall";

const STAGE_HELP: Record<Stage, string> = {
  raw: "Mean power of the ON spectra in the ON ranges and of the reference spectra, per channel, before flagging.",
  flagged:
    "The ON mean without the flagged samples: the recorded interference mask and the samples that depart from each channel's running median by more than k robust standard deviations. Gaps are channels flagged in every spectrum.",
  bandpass:
    "The ON spectra divided by the reference mean channel by channel, then shifted to the LSR velocity grid and averaged. The baseline polynomial is fitted outside the shaded line window.",
  calibrated:
    "Brightness temperature T_B after calibration and the baseline. Reference: the data pack's T_B for the same directions. Residual: T_B minus that. Baseline shape: the slope and curvature the polynomial took out, less its mean. v_max is found on the smoothed profile.",
};

type Props = {
  meta: ObservationMeta | null;
  /** What the main pane says while there is nothing to plot. */
  placeholder: string;
  run: Run | null;
  stage: Stage;
  view: View;
  overlays: Overlays;
  onOverlay: (overlay: Overlay) => void;
  recording: { data: RecordingRows | null; error: string | null };
  bands: Bands;
  onBands: (bands: Bands) => void;
  /** Reference ranges can be drawn (same-recording reference). */
  canAddReference: boolean;
  /** A reference range fits beside the ON ranges. */
  referenceRoom: boolean;
  messages: ReactNode;
};

function Spectrum({ meta, placeholder, run, stage, overlays, onOverlay }: Pick<Props, "meta" | "placeholder" | "run" | "stage" | "overlays" | "onOverlay">) {
  const restHz = meta?.restFrequencyHz ?? HI_REST_HZ;
  const view = run && meta ? stageView(stage, run, meta.format, restHz) : null;
  const entries = view?.entries ?? [];
  const shown = entries.filter((entry) => !entry.overlay || overlays[entry.overlay]);
  const label = STAGES.find((s) => s.id === stage)?.label ?? "";
  return (
    <section className="live-pane live-spectrum processing-main" aria-labelledby="processing-main-title">
      <div className="pane-head">
        <h2 id="processing-main-title">{label}</h2>
        <span className="pane-meta">
          {entries
            .filter((entry) => !entry.overlay)
            .map((entry) => (
              <Key key={entry.label} tone={entry.tone}>
                {entry.label}
              </Key>
            ))}
        </span>
        <div className="pane-tools">
          {entries
            .filter((entry) => entry.overlay)
            .map((entry) => (
              <Toggle key={entry.label} tone={entry.tone} pressed={overlays[entry.overlay as Overlay]} onClick={() => onOverlay(entry.overlay as Overlay)}>
                {entry.label}
              </Toggle>
            ))}
          <HelpTip label={`About the ${label} stage`}>
            <p>{STAGE_HELP[stage]}</p>
            <p>Scroll over the plot to zoom in, or drag across it to pick a range; 0 returns to the full range.</p>
          </HelpTip>
        </div>
      </div>
      <div className="pane-body">
        <SpectrumPlot
          fill
          axis={view?.axis ?? meta?.format ?? { centerFrequencyHz: HI_REST_HZ, sampleRateHz: 2.4e6, channels: 2048 }}
          unit={view?.unit ?? meta?.format.unit ?? "raw"}
          valueLabel={view?.valueLabel}
          series={shown}
          xAxis={view?.xAxis ?? "frequency"}
          xLabel={view?.xLabel}
          velocityRight={view?.velocityRight}
          restFrequencyHz={restHz}
          bands={view?.bands}
          markers={view?.markers}
          description={`${label} stage: ${shown.map((entry) => entry.label).join(", ") || "nothing to plot"}.`}
          placeholder={placeholder}
        />
      </div>
    </section>
  );
}

function RangeKeys({ bands }: { bands: Bands }) {
  return (
    <span className="pane-meta">
      <Key tone="primary">{BAND_NAMES.on}</Key>
      {bands.ref.length > 0 && <Key tone="accent">{BAND_NAMES.ref}</Key>}
    </span>
  );
}

function WaterfallBody({ meta, recording, children }: { meta: ObservationMeta | null; recording: Props["recording"]; children: (data: RecordingRows) => ReactNode }) {
  return (
    <div className="pane-body">
      {meta && recording.data?.id === meta.id ? (
        children(recording.data)
      ) : (
        <p className="pane-empty">{recording.error ?? (meta ? "Reading the spectra…" : "No observation.")}</p>
      )}
    </div>
  );
}

export function ProcessingPlots(props: Props) {
  const { meta, view, recording, bands, onBands, canAddReference, referenceRoom, messages } = props;
  const [showFlags, setShowFlags] = useState(true);
  const [selected, setSelected] = useState<Band | null>(null);
  const n = recording.data?.count ?? 0;

  const add = (kind: Band["kind"]) => {
    const added = addBand(bands, kind, n, Math.max(1, Math.round(n / 10)));
    if (!added) return;
    onBands(added.bands);
    setSelected(added.band);
  };
  const isSelected = selected !== null && bands[selected.kind][selected.index] !== undefined;

  return (
    <div className="processing-plots">
      <div className="live-messages">{messages}</div>

      {view === "spectrum" ? (
        <Spectrum {...props} />
      ) : (
        <section className="live-pane processing-main" aria-labelledby="processing-waterfall-title">
          <div className="pane-head">
            <h2 id="processing-waterfall-title">Waterfall</h2>
            <RangeKeys bands={bands} />
            <div className="pane-tools">
              <Toggle pressed={showFlags} onClick={() => setShowFlags(!showFlags)}>
                Interference overlay
              </Toggle>
              <HelpTip label="About the waterfall">
                <p>Every spectrum of the ON recording, time downward. The bands mark the ON ranges (amber) and the reference ranges of the same recording (blue).</p>
                <p>Overlay: the strip at the right edge shows the share of channels the recording flagged in each row.</p>
              </HelpTip>
            </div>
          </div>
          <WaterfallBody meta={meta} recording={recording}>
            {(data) => meta && <RangeWaterfall recording={data} format={meta.format} bands={bands} showFlags={showFlags} />}
          </WaterfallBody>
        </section>
      )}

      <section className="live-pane processing-ranges" aria-labelledby="processing-ranges-title">
        <div className="pane-head">
          <h2 id="processing-ranges-title">Ranges</h2>
          <RangeKeys bands={bands} />
          <div className="pane-tools">
            <button type="button" className="pane-toggle" onClick={() => add("on")} disabled={n === 0}>
              Add ON
            </button>
            {canAddReference && (
              <button
                type="button"
                className="pane-toggle"
                onClick={() => add("ref")}
                disabled={n === 0 || !referenceRoom}
                aria-describedby={referenceRoom ? undefined : "processing-range-hint"}
              >
                Add reference
              </button>
            )}
            <button
              type="button"
              className="pane-toggle"
              disabled={!isSelected}
              onClick={() => {
                if (!selected) return;
                onBands(removeBand(bands, selected));
                setSelected(null);
              }}
            >
              Remove
            </button>
            <HelpTip label="About the ranges">
              <p>Add ON and Add reference place a new range in the largest free gap. Drag a band to move it, or its top or bottom edge to resize it. The arrow keys move the selected band (Shift: ten times as far); Delete removes it.</p>
              <p>ON ranges are averaged as the target; reference ranges, for a same-recording reference, divide out the bandpass. The two never overlap.</p>
              <p>With a target (l, b) the ON band shows the spectra the target kept; editing it replaces the target with the drawn range.</p>
            </HelpTip>
          </div>
        </div>
        {canAddReference && !referenceRoom && (
          <p className="range-hint" id="processing-range-hint">
            {NO_REFERENCE_ROOM}
          </p>
        )}
        <WaterfallBody meta={meta} recording={recording}>
          {(data) =>
            meta && <RangeWaterfall recording={data} format={meta.format} bands={bands} showFlags={showFlags} selected={isSelected ? selected : null} onSelect={setSelected} onChange={onBands} />
          }
        </WaterfallBody>
      </section>

      <section className="live-pane processing-curve" aria-labelledby="processing-curve-title">
        <div className="pane-head">
          <h2 id="processing-curve-title">Rotation curve</h2>
        </div>
        <div className="pane-body">
          <p className="pane-empty">The rotation curve appears here once observations have a tangent result.</p>
        </div>
      </section>
    </div>
  );
}
