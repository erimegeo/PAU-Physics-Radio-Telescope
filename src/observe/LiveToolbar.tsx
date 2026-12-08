/** Toolbar of the live screen: the settings changed most often, Start/Stop, and the recording status. */

import { HelpTip } from "../components/HelpTip";
import { formatBytes, formatClock, formatDuration, formatNumber } from "../lib/format";
import { MAX_UPLOAD_BYTES, sourceLabel } from "../lib/observation";
import type { FormErrors, FormKey, LiveForm } from "./liveForm";
import type { LiveRecording } from "./recorder";

/** The source choices; a synthetic recording from a data pack's sky is named after the pack. */
function sourceOptions(skyName: string | null) {
  return [
    { value: "synthetic", label: sourceLabel("synthetic", skyName ? { name: skyName } : null) },
    { value: "sdr", label: "RTL-SDR" },
  ];
}
const SPEED_OPTIONS = ["1", "10", "60", "100"].map((value) => ({ value, label: `${value}×` }));

type FieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  disabled: boolean;
};

/** Compact field: the label is read by screen readers and shown on hover; the unit stays visible. */
function ToolInput({ id, label, value, onChange, error, disabled, unit, width, placeholder }: FieldProps & { unit: string; width: number; placeholder?: string }) {
  return (
    <div className={`tb-field${error ? " invalid" : ""}`} title={error ? `${label}: ${error}` : label}>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        style={{ width: `calc(${width}ch + 7px)` }}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="tb-unit" aria-hidden="true">
        {unit}
      </span>
    </div>
  );
}

function ToolSelect({ id, label, value, onChange, error, disabled, options }: FieldProps & { options: { value: string; label: string }[] }) {
  return (
    <div className={`tb-field${error ? " invalid" : ""}`} title={error ? `${label}: ${error}` : label}>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <select id={id} value={value} disabled={disabled} aria-invalid={error ? true : undefined} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Elapsed time, spectra, expected noise and time left of the shown recording; the last one stays after a stop. */
function Status({ shown, running }: { shown: LiveRecording | null; running: boolean }) {
  if (!shown) return <p className="live-status idle">Not recording</p>;
  const { info, latest } = shown;
  const count = latest?.spectrumCount ?? 0;
  const goal = info.plannedSpectra ?? info.sizeLimitSpectra;
  const left = Math.max(0, goal - count) * info.format.integrationS;
  const noise = latest ? `${formatNumber(latest.relativeNoise * 100, 3)} %` : "…";
  const leftText = running ? `${formatClock(left)} left` : "stopped";
  const summary = [
    `Recording time ${formatDuration(latest?.elapsedS ?? 0)}`,
    `${count}${info.plannedSpectra !== null ? ` of ${info.plannedSpectra}` : ""} spectra`,
    `expected relative noise ${noise}`,
    `file ${formatBytes(latest?.bytesWritten ?? 0)} of ${formatBytes(MAX_UPLOAD_BYTES)}`,
    running ? (info.plannedSpectra !== null ? `${formatDuration(left)} left` : `${formatDuration(left)} until the 50 MB limit`) : "stopped",
  ].join(", ");

  return (
    <>
      <div className="live-status" title={summary}>
        <span>
          {running && <span className="live-dot" aria-hidden="true" />}
          <strong>{formatClock(latest?.elapsedS ?? 0)}</strong>
        </span>
        <span>
          <strong>{count}</strong>
          <span className="live-status-total">{info.plannedSpectra !== null ? ` / ${info.plannedSpectra}` : " spectra"}</span>
        </span>
        <span>σ {noise}</span>
        <span>{leftText}</span>
        <span className="sr-only">{summary}</span>
      </div>
      {running && (
        <div
          className="live-progress"
          role="progressbar"
          aria-label={info.plannedSpectra ? "Progress towards the planned duration" : "Progress towards the 50 MB file limit"}
          aria-valuemin={0}
          aria-valuemax={goal}
          aria-valuenow={count}
        >
          <span style={{ width: `${Math.min(100, (count / goal) * 100)}%` }} />
        </div>
      )}
    </>
  );
}

type Props = {
  form: LiveForm;
  set: (key: FormKey) => (value: string) => void;
  errors: FormErrors;
  /** Recording settings are locked while recording or starting. */
  locked: boolean;
  shown: LiveRecording | null;
  running: boolean;
  starting: boolean;
  stopping: boolean;
  /** Number of HI components of the synthetic model, for the source note. */
  components: number;
  /** Description of the data pack the synthetic line comes from (`skyNote`); `null` for the built-in components. */
  sky: string | null;
  /** Name of the data pack the synthetic sky comes from, for the source's label. */
  skyName?: string | null;
  onStart: () => void;
  onStop: () => void;
};

export function LiveToolbar({ form, set, errors, locked, shown, running, starting, stopping, components, sky, skyName = null, onStart, onStop }: Props) {
  const sdr = form.source === "sdr";
  // A running recording decides the source note, not the form.
  const noteSdr = ((running ? shown?.info.source : undefined) ?? form.source) === "sdr";
  const speed = running && shown && shown.info.timeScale > 1 ? shown.info : null;

  return (
    <div className="live-toolbar">
      <ToolSelect id="live-source" label="Source" value={form.source} onChange={set("source")} error={errors.source} disabled={locked} options={sourceOptions(skyName)} />
      <ToolInput
        id="live-frequency"
        label="Center frequency"
        unit="MHz"
        width={8.2}
        value={form.frequency}
        onChange={set("frequency")}
        error={errors.frequency}
        disabled={locked}
      />
      <ToolInput
        id="live-integration"
        label="Integration per spectrum"
        unit="s"
        width={3}
        value={form.integration}
        onChange={set("integration")}
        error={errors.integration}
        disabled={locked}
      />
      {sdr ? (
        <ToolInput
          id="live-gain"
          label="Tuner gain"
          unit="dB"
          width={4}
          placeholder="auto"
          value={form.gain}
          onChange={set("gain")}
          error={errors.gain}
          disabled={locked}
        />
      ) : (
        <ToolSelect id="live-speed" label="Speed" value={form.timeScale} onChange={set("timeScale")} error={errors.timeScale} disabled={locked} options={SPEED_OPTIONS} />
      )}
      {running ? (
        <button type="button" className="btn primary compact" onClick={onStop} disabled={stopping} title="Stop and save the recording">
          {stopping ? "Stopping…" : "Stop"}
        </button>
      ) : (
        <button type="button" className="btn primary compact" onClick={onStart} disabled={starting}>
          {starting ? "Starting…" : "Start"}
        </button>
      )}
      <HelpTip label="About the recording controls">
        {noteSdr ? (
          <p>
            <strong>Source: RTL-SDR.</strong> The app reads raw samples through rtl_sdr (librtlsdr) and averages their FFT
            spectra, as uncalibrated power. A raised region at the band center is the receiver's own DC offset, not a signal;
            it moves with the center frequency. Tuner gain is the number in Gain in the toolbar, in dB; leave it empty for
            automatic gain.
          </p>
        ) : (
          <p>
            <strong>Source: {sourceLabel("synthetic", skyName ? { name: skyName } : null)}.</strong> This data is generated on the computer, not received from the sky; it exercises
            the pipeline until an SDR is connected. Model: system temperature {form.systemTemperature} K,{" "}
            {sky ?? `${components} Gaussian HI components`}, an uncorrected bandpass and noise that follows the radiometer equation. <span className="tag">T</span>
          </p>
        )}
        <p>Center frequency: 1420.405 is the hydrogen line; an FM station near 100 MHz is an easy first test.</p>
        <p>Integration per spectrum: 0.1 s or more; a shorter time updates the plot more often, each spectrum noisier.</p>
        {speed ? (
          <p>
            Speed {formatNumber(speed.timeScale, 0)}×: each integration of {formatDuration(speed.format.integrationS)} is
            produced in {formatDuration(speed.format.integrationS / speed.timeScale)}. Timestamps in the recording follow the
            integration time.
          </p>
        ) : (
          <p>Speed: synthetic source only; shortens a test run.</p>
        )}
        <p>
          Status: recording time, spectra, expected relative noise σ = <code>1/√(Δν·t)</code>{" "}
          <span className="tag tag-k">S21</span> and the time left until the planned duration or the 50 MB file limit.
        </p>
        <p>Spectra are written to this computer as they arrive. You can switch pages; recording continues.</p>
      </HelpTip>
      <Status shown={shown} running={running} />
    </div>
  );
}
