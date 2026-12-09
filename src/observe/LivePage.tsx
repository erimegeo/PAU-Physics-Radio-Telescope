/**
 * Live observation screen: a workspace with the recording controls in the toolbar, the spectrum,
 * waterfall and power against time filling the window, and the rarer settings in the right panel.
 * The plots show the running recording, or the last one until the next start.
 */

import { useEffect, useMemo, useState } from "react";
import { describeError } from "../auth/messages";
import { HelpTip } from "../components/HelpTip";
import { Key, Toggle } from "../components/PaneToggle";
import { SpectrumPlot, type PlotSeries } from "../components/SpectrumPlot";
import { TimeSeriesPlot } from "../components/TimeSeriesPlot";
import { WaterfallPlot } from "../components/WaterfallPlot";
import { Workspace } from "../components/Workspace";
import { insideTauri } from "../lib/api";
import { formatDuration, formatNumber, parseNumber } from "../lib/format";
import { HI_REST_HZ, type SyntheticParams } from "../lib/observation";
import { valuesInBand, type FrequencyAxis } from "../lib/plot";
import { useNav } from "../nav";
import { packsList, type InstalledPack } from "../packs/api";
import { computeDish } from "../tools/dish/dish";
import { observeSettingsGet, observeSyntheticDefaults, type Outcome, type Settings } from "./api";
import { LiveInspector, type Cursor } from "./LiveInspector";
import { LiveToolbar } from "./LiveToolbar";
import {
  belowHorizonWarning,
  chosenPack,
  defaultSky,
  initialForm,
  skyNote,
  startLive,
  TOOLBAR_FIELDS,
  withField,
  withReference,
  type FormErrors,
  type FormKey,
  type LiveForm,
} from "./liveForm";
import { dismissOutcome, initRecorder, stopRecording, useRecorder } from "./recorder";
import { binRange, burstStarts, rowTarget, useLiveRows, useRangePower } from "./useLiveRows";
import { usePointing } from "./usePointing";
import type { ReferenceSuggestion } from "../processing/api";
import { useReferenceSuggestion } from "./useReferenceSuggestion";

/**
 * The form outlives the page, so returning to it during a recording shows the settings in use. The saved
 * settings are kept too, so the page shows at once while they are read again. `skyPicked`: the user chose the sky.
 */
let remembered: { form: LiveForm; synthetic: SyntheticParams; settings: Settings; skyPicked: boolean } | null = null;

function OutcomeBanner({ outcome }: { outcome: Outcome }) {
  const nav = useNav();
  const saved = outcome.meta;
  const failed = outcome.reason === "sourceError" || outcome.reason === "writeError";
  const savedText = saved
    ? `${saved.spectrumCount} spectra (${formatDuration(saved.spectrumCount * saved.format.integrationS)}) saved on this computer.`
    : "";

  let text: string;
  if (failed) {
    text = `Recording ended with an error: ${outcome.error ?? "unknown error"} ${saved ? `Collected so far: ${savedText}` : "There was no data to save."}`;
  } else if (!saved) {
    text = "Stopped before the first spectrum was complete; nothing was saved.";
  } else if (outcome.reason === "durationReached") {
    text = `Planned duration reached. ${savedText}`;
  } else if (outcome.reason === "sizeLimit") {
    text = `Recording stopped because the file reached the 50 MB limit. ${savedText}`;
  } else {
    text = `Recording stopped. ${savedText}`;
  }

  return (
    <div className={`banner live-banner${failed ? " error" : saved ? " ok" : ""}`} role={failed ? "alert" : "status"}>
      <p>{text}</p>
      <div className="actions">
        {saved && (
          <button type="button" className="btn compact" onClick={() => nav("dashboard")}>
            Open the dashboard
          </button>
        )}
        <button type="button" className="btn compact" onClick={dismissOutcome}>
          Close
        </button>
      </div>
    </div>
  );
}

const SERIES = [
  { id: "mean", label: "Mean", tone: "primary" },
  { id: "maxHold", label: "Max hold", tone: "accent" },
  { id: "last", label: "Last", tone: "context" },
] as const;

export function LivePage() {
  const recorder = useRecorder();
  const nav = useNav();
  const [form, setForm] = useState<LiveForm | null>(remembered?.form ?? null);
  /** The saved settings, read each time the page opens: the Dish page may have changed the dish meanwhile. */
  const [settings, setSettings] = useState<Settings | null>(remembered?.settings ?? null);
  const [beamDeg, setBeamDeg] = useState<number | null>(null);
  const [synthetic, setSynthetic] = useState<SyntheticParams | null>(remembered?.synthetic ?? null);
  const [skyPicked, setSkyPicked] = useState(remembered?.skyPicked ?? false);
  /** Installed data packs; `null` until listed. */
  const [installedPacks, setInstalledPacks] = useState<InstalledPack[] | null>(null);
  const packs = installedPacks ?? [];
  const [errors, setErrors] = useState<FormErrors>({});
  const [reveal, setReveal] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  /** A problem after a successful start that does not stop the recording. */
  const [warning, setWarning] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [visible, setVisible] = useState({ mean: true, maxHold: true, last: false });
  const [xAxis, setXAxis] = useState<"frequency" | "velocity">("frequency");
  const [showFlags, setShowFlags] = useState(true);
  /** Frequency window of the spectrum plot [Hz]; `null` is the full band. */
  const [zoom, setZoom] = useState<[number, number] | null>(null);

  useEffect(() => {
    if (!insideTauri()) {
      setFailure("This page runs inside the desktop app. Start it with `pnpm app:dev`.");
      return;
    }
    Promise.all([observeSettingsGet(), observeSyntheticDefaults()])
      .then(([settings, defaults]) => {
        setSettings(settings);
        setSynthetic((current) => current ?? defaults);
        setForm((current) => current ?? initialForm(settings, defaults));
      })
      .catch((error: unknown) => setFailure(`Could not load observation settings: ${describeError(error)}`));
    // Apart from the settings, so a failed status query never hides the page and its Stop control.
    initRecorder().catch((error: unknown) => setFailure(`Could not read the recording state: ${describeError(error)}`));
  }, []);

  useEffect(() => {
    if (insideTauri()) packsList().then(setInstalledPacks, () => setInstalledPacks([]));
  }, []);

  const recording = recorder.recording;
  // The dish of the running recording, else the saved one: the Dish page may change it during a recording.
  const hardware = recording?.info.setup.hardware ?? settings?.hardware ?? null;
  useEffect(() => {
    if (!hardware) return;
    let cancelled = false;
    computeDish(hardware).then(
      (output) => !cancelled && setBeamDeg(output.beamwidthDeg),
      () => !cancelled && setBeamDeg(null),
    );
    return () => {
      cancelled = true;
    };
  }, [hardware]);

  // A remembered pack that is gone or changed falls back to the built-in components, silently.
  useEffect(() => {
    if (installedPacks && form?.sky && !chosenPack(form, installedPacks)) setForm({ ...form, sky: "" });
  }, [installedPacks, form]);

  useEffect(() => {
    if (form && synthetic && settings) remembered = { form, synthetic, settings, skyPicked };
  }, [form, synthetic, settings, skyPicked]);

  const shown = recorder.lastRecording;
  const latest = shown?.latest ?? null;
  const locked = recording !== null || starting;

  // Until the user picks a sky, it is the installed pack recommended for the saved dish; a recording keeps its own.
  useEffect(() => {
    if (!form || !installedPacks || !hardware || skyPicked || locked) return;
    const sky = defaultSky(installedPacks, hardware.dishDiameterM);
    if (form.sky !== sky) setForm({ ...form, sky });
  }, [form, installedPacks, hardware, skyPicked, locked]);

  const pointing = usePointing(form);
  const reference = useReferenceSuggestion(form, hardware?.dishDiameterM ?? null, packs, pointing);
  const live = useLiveRows(shown?.info.id ?? null, rowTarget(shown));
  const rows = live.rows;

  // Axis of the shown recording; before the first one, the band in the form (or the defaults while it is being typed).
  const formCenter = form ? parseNumber(form.frequency) : null;
  const formRate = form ? parseNumber(form.sampleRate) : null;
  const axis: FrequencyAxis = shown
    ? shown.info.format
    : formCenter && formRate && form
      ? { centerFrequencyHz: formCenter * 1e6, sampleRateHz: formRate * 1e6, channels: Number(form.channels) }
      : {
          centerFrequencyHz: synthetic?.centerFrequencyHz ?? HI_REST_HZ,
          sampleRateHz: synthetic?.sampleRateHz ?? 2.4e6,
          channels: synthetic?.channels ?? 2048,
        };
  const formRest = form ? parseNumber(form.restFrequency) : null;
  const restFrequencyHz = shown?.restFrequencyHz ?? (formRest ? formRest * 1e6 : HI_REST_HZ);
  const integrationS = shown?.info.format.integrationS ?? 1;

  const rangeValues = useRangePower(rows, zoom ? binRange(axis, rows.bins, zoom) : null);
  const times = useMemo(() => Float32Array.from({ length: rows.count }, (_, i) => i * integrationS), [rows.count, integrationS]);
  const markers = useMemo(() => burstStarts(rows, integrationS), [rows, integrationS]);

  const skyPack = form ? chosenPack(form, packs) : undefined;

  const trackReference = (suggestion: ReferenceSuggestion) => {
    setForm((current) => (current ? withReference(current, { lDeg: suggestion.lDeg, bDeg: suggestion.bDeg }) : current));
    setErrors((current) => ({ ...current, reference: undefined, targetLon: undefined, targetLat: undefined }));
  };
  const horizonWarning = form ? belowHorizonWarning(form, skyPack, pointing.target?.belowHorizon === true) : null;

  const set = (key: FormKey) => (value: string) => {
    if (key === "sky") setSkyPicked(true);
    setForm((current) => (current ? withField(current, key, value) : current));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const start = async () => {
    if (!form || !synthetic) return;
    const tracking =
      form.mode === "tracking" && pointing.target
        ? { azimuthDeg: pointing.target.current.azDeg, elevationDeg: pointing.target.current.elDeg }
        : null;
    setFailure(null);
    setWarning(null);
    setStarting(true);
    try {
      const started = await startLive(form, synthetic, tracking, packs);
      setErrors(started.ok ? {} : started.errors);
      if (started.ok) {
        setSettings(started.settings);
        setWarning(started.warning);
      } else {
        setReveal((n) => n + 1);
        if (started.other.length > 0) setFailure(started.other.join(" "));
      }
    } catch (error) {
      setErrors({});
      setFailure(`Could not start recording: ${describeError(error)}`);
    } finally {
      setStarting(false);
    }
  };

  // The rows saved after the last update are pulled once the recording has ended (`rowTarget`).
  const stop = async () => {
    setStopping(true);
    setFailure(await stopRecording());
    setStopping(false);
  };

  if (!form || !synthetic || !settings || !hardware) {
    return (
      <div className="live-loading">
        {failure ? (
          <p className="banner error" role="alert">
            {failure}
          </p>
        ) : (
          <p className="muted">Loading the observation settings…</p>
        )}
      </div>
    );
  }

  const series: PlotSeries[] = latest
    ? SERIES.filter((entry) => visible[entry.id]).map((entry) => ({ label: entry.label, values: latest[entry.id], tone: entry.tone }))
    : [];
  const fullBand: [number, number] = [axis.centerFrequencyHz - axis.sampleRateHz / 2, axis.centerFrequencyHz + axis.sampleRateHz / 2];
  const [lowHz, highHz] = zoom ?? fullBand;
  const inWindow = latest ? valuesInBand(latest.mean, axis, lowHz, highHz) : [];
  const cursor: Cursor | null = latest
    ? {
        lowHz,
        highHz,
        full: zoom === null,
        restFrequencyHz,
        meanPower: inWindow.length > 0 ? inWindow.reduce((sum, value) => sum + value, 0) / inWindow.length : null,
        unit: shown?.info.format.unit ?? "raw",
      }
    : null;

  const fieldMessages = (Object.keys(TOOLBAR_FIELDS) as FormKey[])
    .filter((key) => errors[key])
    .map((key) => `${TOOLBAR_FIELDS[key]}: ${errors[key]}`);
  const panelHasErrors = (Object.keys(errors) as FormKey[]).some((key) => errors[key] && !(key in TOOLBAR_FIELDS));
  // Once the recording has ended, a waterfall short of the saved spectra says so instead of failing silently.
  const savedRows = recording === null ? (shown?.savedSpectra ?? null) : null;
  const missingRows = savedRows !== null && rows.count < savedRows;
  const powerSeries =
    zoom && rangeValues
      ? [
          { label: "Whole band", values: rows.bandPower, tone: "context" as const },
          { label: "Visible range", values: rangeValues, tone: "primary" as const },
        ]
      : [{ label: "Whole band", values: rows.bandPower, tone: "primary" as const }];
  const placeholder = recording
    ? `Waiting for the first spectrum (${formatDuration(recording.info.format.integrationS / recording.info.timeScale)}).`
    : "Start a recording to see the spectrum here.";

  return (
    <Workspace
      toolbar={
        <LiveToolbar
          form={form}
          set={set}
          errors={errors}
          locked={locked}
          shown={shown}
          running={recording !== null}
          starting={starting}
          stopping={stopping}
          components={synthetic.components.length}
          sky={skyPack ? skyNote(skyPack, hardware.mainBeamEfficiency) : null}
          skyName={skyPack?.name ?? null}
          onStart={start}
          onStop={stop}
        />
      }
      inspector={
        <LiveInspector
          form={form}
          set={set}
          errors={errors}
          locked={locked}
          reveal={reveal}
          shown={shown}
          pointing={pointing}
          cursor={cursor}
          packs={packs}
          reference={reference}
          onTrackReference={trackReference}
          dish={hardware}
          beamDeg={beamDeg}
          onOpenDish={() => nav("dish")}
        />
      }
    >
      <div className="live-plots">
        <div className="live-messages">
          {failure && (
            <p className="banner error live-banner" role="alert">
              {failure}
            </p>
          )}
          {warning && (
            <p className="banner warn live-banner" role="status">
              {warning}
            </p>
          )}
          {horizonWarning && (
            <p className="banner warn live-banner" role="status">
              {horizonWarning}
            </p>
          )}
          {fieldMessages.length > 0 && (
            <p className="banner error live-banner" role="alert">
              {fieldMessages.join(" ")}
            </p>
          )}
          {panelHasErrors && (
            <p className="banner error live-banner" role="alert">
              Check the settings marked in the panel on the right.
            </p>
          )}
          {recorder.lastOutcome && !recording && <OutcomeBanner outcome={recorder.lastOutcome} />}
        </div>

        <section className="live-pane live-spectrum" aria-labelledby="live-spectrum-title">
          <div className="pane-head">
            <h2 id="live-spectrum-title">Spectrum</h2>
            <div className="pane-tools">
              {SERIES.map((entry) => (
                <Toggle
                  key={entry.id}
                  tone={entry.tone}
                  pressed={visible[entry.id]}
                  onClick={() => setVisible((current) => ({ ...current, [entry.id]: !current[entry.id] }))}
                >
                  {entry.label}
                </Toggle>
              ))}
              <span className="pane-sep" aria-hidden="true" />
              <Toggle pressed={xAxis === "frequency"} onClick={() => setXAxis("frequency")}>
                MHz
              </Toggle>
              <Toggle pressed={xAxis === "velocity"} onClick={() => setXAxis("velocity")}>
                km/s
              </Toggle>
              <HelpTip label="About the spectrum">
                <p>
                  The source produces an averaged spectrum at a fixed interval; the plot shows the latest spectrum and the
                  running average. When you stop, the observation is saved on this computer.
                </p>
                <p>Mean: average of all spectra so far. Max hold: the highest value in each channel during the latest integration. Last: the latest spectrum.</p>
                <p>
                  km/s is the topocentric radio-convention velocity about the rest frequency in Receiver; frequency still increases
                  to the right. The tooltip also gives v<sub>LSR</sub> for where the dish points now.
                </p>
                <p>Scroll over the plot to zoom in, or drag across it to pick a frequency range; 0 returns to the full band.</p>
              </HelpTip>
            </div>
          </div>
          <div className="pane-body">
            <SpectrumPlot
              fill
              axis={axis}
              unit={shown?.info.format.unit ?? "raw"}
              series={series}
              xAxis={xAxis}
              restFrequencyHz={restFrequencyHz}
              lsrCorrectionKms={pointing.dish?.lsrCorrectionKms ?? null}
              onWindowChange={setZoom}
              description={`Live spectrum: ${series.map((entry) => entry.label).join(", ") || "no series"} of ${latest?.spectrumCount ?? 0} spectra.`}
              placeholder={placeholder}
            />
          </div>
        </section>

        <section className="live-pane live-waterfall" aria-labelledby="live-waterfall-title">
          <div className="pane-head">
            <h2 id="live-waterfall-title">Waterfall</h2>
            <span className="pane-meta">
              {/* One text node: `.pane-meta` is a flex row with gaps. */}
              <span
                className={missingRows ? "pane-warn" : undefined}
                title={missingRows ? "Some spectra of this recording did not reach the waterfall." : undefined}
              >
                {missingRows ? `${rows.count} of ${savedRows} rows` : `${rows.count} ${rows.count === 1 ? "row" : "rows"}`}, oldest at
                the top
              </span>
            </span>
            <div className="pane-tools">
              <Toggle pressed={showFlags} onClick={() => setShowFlags(!showFlags)}>
                Interference overlay
              </Toggle>
              <HelpTip label="About the waterfall">
                <p>One row per spectrum, time downward; the frequency axis follows the spectrum above, zoom included.</p>
                <p>
                  Overlay: the strip at the right edge shows the share of flagged channels in each row (amber) and burst rows
                  (red); dashed lines mark steady interference lines.
                </p>
              </HelpTip>
            </div>
          </div>
          <div className="pane-body">
            <WaterfallPlot
              rows={rows.values}
              rowCount={rows.count}
              bins={rows.bins}
              axis={axis}
              window={zoom}
              flagged={rows.flagged}
              burst={rows.burst}
              lineMarkersHz={latest?.rfi.steadyLinesHz}
              showFlags={showFlags}
            />
            {rows.count === 0 && <p className="pane-empty">{live.error ?? "No spectra yet."}</p>}
          </div>
          {live.error && rows.count > 0 && (
            <p className="field-error" role="alert">
              Waterfall rows: {live.error}
            </p>
          )}
        </section>

        <section className="live-pane live-power" aria-labelledby="live-power-title">
          <div className="pane-head">
            <h2 id="live-power-title">Power vs time</h2>
            <span className="pane-meta">
              {powerSeries.map((entry) => (
                <Key key={entry.label} tone={entry.tone}>
                  {entry.label}
                  {entry.label === "Visible range" && ` ${formatNumber(lowHz / 1e6, 3)}–${formatNumber(highHz / 1e6, 3)} MHz`}
                </Key>
              ))}
              <Key tone="burst">Burst</Key>
            </span>
            <div className="pane-tools">
              <HelpTip label="About power against time">
                <p>
                  Mean channel power of each spectrum: over the whole band, and over the range visible in the spectrum once you
                  zoom in. Red lines mark the start of each burst. Time is recording time.
                </p>
              </HelpTip>
            </div>
          </div>
          <div className="pane-body">
            <TimeSeriesPlot times={times} series={powerSeries} markers={markers} description="Mean channel power against recording time" />
            {rows.count === 0 && <p className="pane-empty">No spectra yet.</p>}
          </div>
        </section>
      </div>
    </Workspace>
  );
}
