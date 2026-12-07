import { useEffect, useState } from "react";
import { describeError } from "../auth/messages";
import { SelectField, TextAreaField, TextField } from "../components/Field";
import { SpectrumPlot } from "../components/SpectrumPlot";
import { insideTauri } from "../lib/api";
import { formatBytes, formatDuration, formatInput, formatNumber, parseNumber } from "../lib/format";
import { DEFAULT_DISH_DIAMETER_M, HI_REST_HZ, MAX_UPLOAD_BYTES, type SyntheticParams } from "../lib/observation";
import { useNav } from "../nav";
import {
  observeSettingsGet,
  observeSyntheticDefaults,
  type Outcome,
  type StartInfo,
  type StartRequest,
  type Update,
} from "./api";
import { dismissOutcome, initRecorder, startRecording, stopRecording, useRecorder } from "./recorder";

type FormKey =
  | "source"
  | "frequency"
  | "targetName"
  | "azimuth"
  | "elevation"
  | "integration"
  | "durationMin"
  | "channels"
  | "timeScale"
  | "notes"
  | "latitude"
  | "longitude"
  | "height"
  | "dish"
  | "feed"
  | "lna"
  | "sdr"
  | "gain"
  | "deviceName";

type Form = Record<FormKey, string>;
type Errors = Partial<Record<FormKey, string>>;

/** Form field for each field name reported in errors from the Rust side. */
const SERVER_FIELDS: Record<string, FormKey> = {
  targetName: "targetName",
  notes: "notes",
  "pointing.azimuthDeg": "azimuth",
  "pointing.elevationDeg": "elevation",
  source: "source",
  "synthetic.centerFrequencyHz": "frequency",
  "synthetic.integrationS": "integration",
  "synthetic.channels": "channels",
  maxDurationS: "durationMin",
  timeScale: "timeScale",
  "site.latitudeDeg": "latitude",
  "site.longitudeDeg": "longitude",
  "site.heightM": "height",
  "hardware.dish": "dish",
  "hardware.feed": "feed",
  "hardware.lna": "lna",
  "hardware.sdr": "sdr",
  "hardware.gain": "gain",
  deviceName: "deviceName",
};

const SITE_AND_HARDWARE: FormKey[] = ["latitude", "longitude", "height", "dish", "feed", "lna", "sdr", "gain", "deviceName"];
const NUMBER_MESSAGE = "Enter a number (for example 45 or 0.5).";

const SOURCE_OPTIONS = [
  { value: "synthetic", label: "Synthetic (no hardware)" },
  { value: "sdr", label: "RTL-SDR" },
];
const CHANNEL_OPTIONS =["512", "1024", "2048", "4096"].map((value) => ({ value, label: `${value} channels` }));
const SPEED_OPTIONS = [
  { value: "1", label: "Real time" },
  { value: "10", label: "10× faster" },
  { value: "60", label: "60× faster" },
];

const HARDWARE_FIELDS: { key: FormKey; label: string; placeholder: string }[] = [
  { key: "dish", label: "Dish", placeholder: "3 m, f/D 0.40" },
  { key: "feed", label: "Feed", placeholder: "cantenna, 150 mm" },
  { key: "lna", label: "LNA", placeholder: "SAWbird+ H1" },
  { key: "sdr", label: "SDR", placeholder: "RTL-SDR Blog V4" },
  { key: "gain", label: "Gain setting", placeholder: "" },
];

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function buildRequest(form: Form, synthetic: SyntheticParams): { request: StartRequest | null; errors: Errors } {
  const errors: Errors = {};
  const number = (key: FormKey): number => {
    const value = parseNumber(form[key]);
    if (value === null) errors[key] = NUMBER_MESSAGE;
    return value ?? 0;
  };

  const sdr = form.source === "sdr";
  const frequencyMhz = sdr ? number("frequency") : 0;
  const azimuthDeg = number("azimuth");
  const elevationDeg = number("elevation");
  const integrationS = number("integration");
  const latitudeDeg = number("latitude");
  const longitudeDeg = number("longitude");
  const heightM = number("height");

  let maxDurationS: number | null = null;
  if (form.durationMin.trim() !== "") {
    const minutes = parseNumber(form.durationMin);
    if (minutes === null) errors.durationMin = NUMBER_MESSAGE;
    else maxDurationS = minutes * 60;
  }
  if (Object.keys(errors).length > 0) return { request: null, errors };

  return {
    errors,
    request: {
      setup: {
        targetName: form.targetName.trim(),
        notes: form.notes.trim(),
        site: { latitudeDeg, longitudeDeg, heightM },
        pointing: { mode: "fixed", azimuthDeg, elevationDeg, target: null },
        hardware: {
          dish: form.dish.trim(),
          dishDiameterM: DEFAULT_DISH_DIAMETER_M,
          feed: form.feed.trim(),
          lna: form.lna.trim(),
          sdr: form.sdr.trim(),
          gain: form.gain.trim(),
        },
        deviceName: form.deviceName.trim(),
      },
      source: sdr ? "sdr" : "synthetic",
      synthetic: {
        ...synthetic,
        centerFrequencyHz: sdr ? Math.round(frequencyMhz * 1e6) : synthetic.centerFrequencyHz,
        channels: Number(form.channels),
        integrationS,
        seed: randomSeed(),
      },
      timeScale: sdr ? 1 : Number(form.timeScale),
      maxDurationS,
      restFrequencyHz: HI_REST_HZ,
    },
  };
}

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
    <div className={`banner${failed ? " error" : saved ? " ok" : ""}`} role={failed ? "alert" : "status"}>
      <p>{text}</p>
      <div className="actions">
        {saved && (
          <button type="button" className="btn" onClick={() => nav("dashboard")}>
            Open the dashboard
          </button>
        )}
        <button type="button" className="btn" onClick={dismissOutcome}>
          Close
        </button>
      </div>
    </div>
  );
}

function LivePanel({ info, latest }: { info: StartInfo; latest: Update | null }) {
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const count = latest?.spectrumCount ?? 0;
  const goal = info.plannedSpectra ?? info.sizeLimitSpectra;
  const axis = {
    centerFrequencyHz: info.format.centerFrequencyHz,
    sampleRateHz: info.format.sampleRateHz,
    channels: info.format.channels,
  };

  const stop = async () => {
    setStopping(true);
    setFailure(await stopRecording());
    setStopping(false);
  };

  return (
    <section className="panel" aria-labelledby="live-title">
      <div className="table-head">
        <div>
          <h2 id="live-title">
            <span className="live-dot" aria-hidden="true" /> Recording: {info.setup.targetName || "untitled observation"}
          </h2>
          <p className="muted">
            Spectra are written to this computer as they arrive. You can switch pages; recording continues.
          </p>
        </div>
        <button type="button" className="btn primary" onClick={stop} disabled={stopping}>
          {stopping ? "Stopping…" : "Stop and save"}
        </button>
      </div>

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      <SpectrumPlot
        axis={axis}
        unit={info.format.unit}
        series={
          latest
            ? [
                { label: "Latest spectrum", values: latest.last, tone: "context" },
                { label: "Average", values: latest.mean, tone: "primary" },
              ]
            : []
        }
        description={`Live spectrum: average of ${count} spectra and the latest spectrum.`}
        placeholder={`Waiting for the first spectrum (${formatDuration(info.format.integrationS / info.timeScale)}).`}
      />

      <div
        className="meter"
        role="progressbar"
        aria-label={info.plannedSpectra ? "Progress towards the planned duration" : "Progress towards the 50 MB file limit"}
        aria-valuemin={0}
        aria-valuemax={goal}
        aria-valuenow={count}
      >
        <span style={{ width: `${Math.min(100, (count / goal) * 100)}%` }} />
      </div>

      <dl className="counters">
        <div>
          <dt>Spectra</dt>
          <dd>
            {count}
            {info.plannedSpectra !== null && <span className="out-unit"> / {info.plannedSpectra}</span>}
          </dd>
        </div>
        <div>
          <dt>Total integration</dt>
          <dd>{formatDuration(latest?.elapsedS ?? 0)}</dd>
        </div>
        <div>
          <dt>File size</dt>
          <dd>
            {formatBytes(latest?.bytesWritten ?? 0)}
            <span className="out-unit"> / {formatBytes(MAX_UPLOAD_BYTES)}</span>
          </dd>
        </div>
        <div>
          <dt>Expected relative noise</dt>
          <dd>
            {latest ? `${formatNumber(latest.relativeNoise * 100, 3)} %` : "…"}
            <span className="out-formula">
              <code>1/√(Δν·t)</code>
              <span className="tag tag-k">S21</span>
            </span>
          </dd>
        </div>
      </dl>
      {info.timeScale > 1 && (
        <p className="muted">
          Speed {formatNumber(info.timeScale, 0)}×: each integration of {formatDuration(info.format.integrationS)} is produced in{" "}
          {formatDuration(info.format.integrationS / info.timeScale)}. Timestamps in the recording follow the integration
          time.
        </p>
      )}
    </section>
  );
}

export function LivePage() {
  const recorder = useRecorder();
  const [form, setForm] = useState<Form | null>(null);
  const [synthetic, setSynthetic] = useState<SyntheticParams | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!insideTauri()) {
      setFailure("This page runs inside the desktop app. Start it with `pnpm app:dev`.");
      return;
    }
    Promise.all([observeSettingsGet(), observeSyntheticDefaults(), initRecorder()])
      .then(([settings, defaults]) => {
        setSynthetic(defaults);
        setForm({
          source: "synthetic",
          frequency: formatInput(defaults.centerFrequencyHz / 1e6),
          targetName: "",
          azimuth: "180",
          elevation: "45",
          integration: formatInput(defaults.integrationS),
          durationMin: "5",
          channels: String(defaults.channels),
          timeScale: "1",
          notes: "",
          latitude: formatInput(settings.site.latitudeDeg),
          longitude: formatInput(settings.site.longitudeDeg),
          height: formatInput(settings.site.heightM),
          dish: settings.hardware.dish,
          feed: settings.hardware.feed,
          lna: settings.hardware.lna,
          sdr: settings.hardware.sdr,
          gain: settings.hardware.gain,
          deviceName: settings.deviceName,
        });
      })
      .catch((error: unknown) => setFailure(`Could not load observation settings: ${describeError(error)}`));
  }, []);

  const recording = recorder.recording;
  const locked = recording !== null || starting;
  const set = (key: FormKey) => (value: string) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const start = async () => {
    if (!form || !synthetic) return;
    const built = buildRequest(form, synthetic);
    setErrors(built.errors);
    setFailure(null);
    if (!built.request) return;

    setStarting(true);
    try {
      const fieldErrors = await startRecording(built.request);
      if (fieldErrors) {
        const mapped: Errors = {};
        const other: string[] = [];
        for (const error of fieldErrors) {
          const key = SERVER_FIELDS[error.field];
          if (key) mapped[key] ??= error.message;
          else other.push(error.message);
        }
        setErrors(mapped);
        if (other.length > 0) setFailure(other.join(" "));
      }
    } catch (error) {
      setFailure(`Could not start recording: ${describeError(error)}`);
    } finally {
      setStarting(false);
    }
  };

  const siteHasError = SITE_AND_HARDWARE.some((key) => errors[key]);
  // A recording started before this page was opened decides the note, not the fresh form.
  const sdr = (recording?.info.source ?? form?.source) === "sdr";

  return (
    <div className="tool">
      <header className="tool-head">
        <h1>Live observation</h1>
        <p className="lead">
          The source produces an averaged spectrum at a fixed interval; the plot shows the latest spectrum and the running
          average. When you stop, the observation is saved on this computer.
        </p>
      </header>

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      {form && synthetic && (
        <div className="tool-body">
          <form className="panel form" onSubmit={(event) => event.preventDefault()} noValidate>
            <h2>Observation</h2>
            <SelectField
              id="live-source"
              label="Source"
              value={form.source}
              onChange={set("source")}
              error={errors.source}
              disabled={locked}
              options={SOURCE_OPTIONS}
            />
            {sdr && (
              <TextField
                id="live-frequency"
                label="Center frequency"
                kind="decimal"
                unit="MHz"
                value={form.frequency}
                onChange={set("frequency")}
                error={errors.frequency}
                disabled={locked}
                hint="1420.405 is the hydrogen line; an FM station near 100 MHz is an easy first test"
              />
            )}
            <TextField
              id="live-target"
              label="Target name"
              value={form.targetName}
              onChange={set("targetName")}
              error={errors.targetName}
              disabled={locked}
              placeholder="Cygnus, l = 80°"
            />
            <TextField
              id="live-azimuth"
              label="Azimuth"
              kind="decimal"
              unit="°"
              value={form.azimuth}
              onChange={set("azimuth")}
              error={errors.azimuth}
              disabled={locked}
              hint="From north towards east; south is 180°"
            />
            <TextField
              id="live-elevation"
              label="Elevation"
              kind="decimal"
              unit="°"
              value={form.elevation}
              onChange={set("elevation")}
              error={errors.elevation}
              disabled={locked}
              hint="Above the horizon, 0 to 90"
            />
            <TextField
              id="live-integration"
              label="Integration per spectrum"
              kind="decimal"
              unit="s"
              value={form.integration}
              onChange={set("integration")}
              error={errors.integration}
              disabled={locked}
              hint={sdr ? "0.1 s or more; a shorter time updates the plot more often, each spectrum noisier" : undefined}
            />
            <TextField
              id="live-duration"
              label="Total duration"
              kind="decimal"
              unit="min"
              value={form.durationMin}
              onChange={set("durationMin")}
              error={errors.durationMin}
              disabled={locked}
              hint="Leave empty to record until you stop or the file reaches 50 MB"
            />
            <SelectField
              id="live-channels"
              label="Channels"
              value={form.channels}
              onChange={set("channels")}
              error={errors.channels}
              disabled={locked}
              options={CHANNEL_OPTIONS}
            />
            {!sdr && (
              <SelectField
                id="live-speed"
                label="Speed"
                value={form.timeScale}
                onChange={set("timeScale")}
                error={errors.timeScale}
                disabled={locked}
                options={SPEED_OPTIONS}
                hint="Synthetic source only: shortens a test run"
              />
            )}
            <TextAreaField
              id="live-notes"
              label="Notes"
              value={form.notes}
              onChange={set("notes")}
              error={errors.notes}
              disabled={locked}
              maxLength={4000}
            />

            <details className="fold" open={siteHasError || undefined}>
              <summary>Site and hardware</summary>
              <div className="fold-body">
                <TextField
                  id="live-latitude"
                  label="Latitude"
                  kind="decimal"
                  unit="°"
                  value={form.latitude}
                  onChange={set("latitude")}
                  error={errors.latitude}
                  disabled={locked}
                  hint="North positive"
                />
                <TextField
                  id="live-longitude"
                  label="Longitude"
                  kind="decimal"
                  unit="°"
                  value={form.longitude}
                  onChange={set("longitude")}
                  error={errors.longitude}
                  disabled={locked}
                  hint="East positive"
                />
                <TextField
                  id="live-height"
                  label="Height"
                  kind="decimal"
                  unit="m"
                  value={form.height}
                  onChange={set("height")}
                  error={errors.height}
                  disabled={locked}
                />
                <p className="field-hint">
                  The default is Denizli, Türkiye; longitude and height are approximate. <span className="tag">U</span> Enter
                  your own site; it is remembered for the next observation.
                </p>
                {HARDWARE_FIELDS.map((field) => (
                  <TextField
                    key={field.key}
                    id={`live-${field.key}`}
                    label={field.label}
                    value={form[field.key]}
                    onChange={set(field.key)}
                    error={errors[field.key]}
                    disabled={locked}
                    placeholder={field.placeholder}
                  />
                ))}
                <TextField
                  id="live-device"
                  label="Device name"
                  value={form.deviceName}
                  onChange={set("deviceName")}
                  error={errors.deviceName}
                  disabled={locked}
                  hint="The computer that records the observation"
                />
              </div>
            </details>

            <button type="button" className="btn primary" onClick={start} disabled={locked}>
              {starting ? "Starting…" : recording ? "Recording" : "Start recording"}
            </button>
          </form>

          <div className="results">
            {sdr ? (
              <p className="banner" role="note">
                <strong>Source: RTL-SDR.</strong> The app reads raw samples through rtl_sdr (librtlsdr) and averages
                their FFT spectra, as uncalibrated power. A raised region at the band center is the receiver's own DC
                offset, not a signal; it moves with the center frequency. Tuner
                gain is the number in Gain setting under Site and hardware, in dB; leave it empty for automatic gain.
              </p>
            ) : (
              <p className="banner" role="note">
                <strong>Source: synthetic.</strong> This data is generated on the computer, not received from the sky; it
                exercises the pipeline until an SDR is connected. Model: system temperature{" "}
                {formatNumber(synthetic.systemTemperatureK, 0)} K, {synthetic.components.length} Gaussian HI components, an
                uncorrected bandpass and noise that follows the radiometer equation. <span className="tag">T</span>
              </p>
            )}

            {recorder.lastOutcome && !recording && <OutcomeBanner outcome={recorder.lastOutcome} />}

            {recording ? (
              <LivePanel info={recording.info} latest={recording.latest} />
            ) : (
              <section className="panel empty" aria-label="Live spectrum">
                <p>Start a recording to see the spectrum here.</p>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
