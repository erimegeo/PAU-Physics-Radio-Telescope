/** Right panel of the live screen: interference summary, visible range, target and pointing helper, receiver, rarer settings. */

import { CheckboxField, SelectField, TextAreaField, TextField } from "../components/Field";
import { HelpTip } from "../components/HelpTip";
import { InspectorSection } from "../components/InspectorSection";
import { Readout } from "../components/Readout";
import { formatClock, formatDateTime, formatInput, formatNumber, parseNumber } from "../lib/format";
import type { Hardware, Unit } from "../lib/observation";
import type { InstalledPack } from "../packs/api";
import { recommendPack } from "../packs/suitability";
import type { ReferenceSuggestion } from "../processing/api";
import { lsrVelocityKms, velocityKms } from "../lib/velocity";
import { chosenPack, HI_REST_MHZ, skyChoice, type FormErrors, type FormKey, type LiveForm } from "./liveForm";
import type { LiveRecording } from "./recorder";
import { meridianAzimuthDeg, pointingNotes, type PointingState } from "./usePointing";
import type { ReferenceState } from "./useReferenceSuggestion";

/** The frequency range shown in the spectrum plot and the mean of the Mean spectrum over it. */
export type Cursor = { lowHz: number; highHz: number; full: boolean; restFrequencyHz: number; meanPower: number | null; unit: Unit };

const CHANNEL_OPTIONS = ["512", "1024", "2048", "4096"].map((value) => ({ value, label: `${value} channels` }));
const MODE_OPTIONS = [
  { value: "fixed", label: "Fixed (drift scan)" },
  { value: "tracking", label: "Tracking" },
];
const FRAME_OPTIONS = [
  { value: "galactic", label: "Galactic (l, b)" },
  { value: "equatorial", label: "Equatorial (RA, Dec)" },
];
const RFI_OPTIONS = [
  { value: "off", label: "None" },
  { value: "on", label: "Carrier and bursts" },
];

const TARGET_KEYS: FormKey[] = ["targetName", "reference", "mode", "azimuth", "elevation", "targetFrame", "targetLon", "targetLat"];
const RECEIVER_KEYS: FormKey[] = ["sampleRate", "channels", "restFrequency"];
const MORE_KEYS: FormKey[] = [
  "notes",
  "durationMin",
  "latitude",
  "longitude",
  "height",
  "feed",
  "lna",
  "sdr",
  "deviceName",
  "systemTemperature",
  "sky",
  "rfi",
  "carrierOffset",
  "carrierK",
  "burstsPerMinute",
  "burstDuration",
  "burstWidth",
  "burstK",
];

function degrees(value: number, digits: number): string {
  return `${formatNumber(value, digits)}°`;
}

function signed(value: number, digits: number): string {
  return `${value >= 0 ? "+" : "−"}${formatNumber(Math.abs(value), digits)}`;
}

/** Raw SDR power is around 1e-7, so small and large values are written with an exponent. */
function formatPower(value: number, unit: Unit): string {
  const text = Math.abs(value) >= 0.01 && Math.abs(value) < 1e5 ? formatNumber(value, 2) : value.toExponential(3);
  return unit === "kelvin" ? `${text} K` : text;
}

type Props = {
  form: LiveForm;
  set: (key: FormKey) => (value: string) => void;
  errors: FormErrors;
  locked: boolean;
  /** Raised on each failed start; the sections holding an error reopen. */
  reveal: number;
  shown: LiveRecording | null;
  pointing: PointingState;
  cursor: Cursor | null;
  /** Installed data packs; the HI cubes among them are offered as the sky of a synthetic recording. */
  packs: InstalledPack[];
  /** The suggested reference direction (tracking mode). */
  reference: ReferenceState;
  /** Sets the target to a suggested direction and flags the recording as a reference. */
  onTrackReference: (suggestion: ReferenceSuggestion) => void;
  /** The dish shown read-only: the running recording's, else the saved one, which the Dish page changes. */
  dish: Hardware;
  /** Beam width of that dish at the HI line [deg]; `null` until computed. */
  beamDeg: number | null;
  onOpenDish: () => void;
};

export function LiveInspector({ form, set, errors, locked, reveal, shown, pointing, cursor, packs, reference, onTrackReference, dish, beamDeg, onOpenDish }: Props) {
  const sdr = form.source === "sdr";
  const rfi = shown?.latest?.rfi ?? null;
  const field = (key: FormKey) => ({ value: form[key], onChange: set(key), error: errors[key], disabled: locked });
  // Sections are remounted after each failed start (`key`), opening those that hold an error.
  const opens = (keys: FormKey[], byDefault = true) => byDefault || keys.some((key) => errors[key]);
  const hiCubes = packs.filter((pack) => pack.kind === "hi-cube");
  const skyPack = chosenPack(form, packs);
  // No installed HI cube can be smoothed to this dish's beam (`packServesDish`).
  const coarse = skyPack !== undefined && recommendPack(packs, dish.dishDiameterM)?.serves === false;
  const skyOptions = [
    { value: "", label: "Built-in components" },
    ...hiCubes.map((pack) => ({ value: skyChoice(pack), label: `HI4PI sky (${pack.name} v${pack.version})` })),
  ];
  const lsr = pointing.dish?.lsrCorrectionKms ?? null;

  return (
    <>
      <InspectorSection title="Interference">
        <div className="section-help">
          <HelpTip label="About the interference summary">
            <p>
              Flagged channels: the share of channels whose spectral kurtosis says the power was not steady noise within the
              integration, over the whole recording.
            </p>
            <p>
              A burst is a spectrum whose band power departs from the last minute's median by more than about 5σ, or with more
              than 10 % of its channels flagged; consecutive spectra count as one burst.
            </p>
            <p>
              Steady lines: channels flagged in at least half of the last minute's spectra, or a narrow peak in its mean, a few
              channels wide unlike the HI line, standing above the expected radiometer noise. They are drawn as dashed lines on
              the waterfall. Band-power bursts are judged only with integrations of 2 s or less, steady lines with 6 s or less.
            </p>
          </HelpTip>
        </div>
        {rfi ? (
          <>
            <Readout
              rows={[
                ["Flagged channels", `${formatNumber(rfi.flaggedFraction * 100, 2)} %`],
                ["Bursts", String(rfi.bursts)],
                ["Last burst", rfi.lastBurstS === null ? "None" : `at ${formatClock(rfi.lastBurstS)}`],
              ]}
            />
            <h3 className="inspector-subhead">Steady lines</h3>
            {rfi.steadyLinesHz.length === 0 ? (
              <p className="muted">None</p>
            ) : (
              <ul className="line-list">
                {rfi.steadyLinesHz.map((hz) => (
                  <li key={hz}>{formatNumber(hz / 1e6, 4)} MHz</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="muted">Shown once a recording has spectra.</p>
        )}
      </InspectorSection>

      <InspectorSection title="Cursor">
        {cursor ? (
          <>
            <Readout
              rows={[
                [
                  cursor.full ? "Full band" : "Visible range",
                  `${formatNumber(cursor.lowHz / 1e6, 4)}–${formatNumber(cursor.highHz / 1e6, 4)} MHz`,
                ],
                [
                  "Topocentric velocity",
                  `${formatNumber(velocityKms(cursor.lowHz, cursor.restFrequencyHz), 1)} to ${formatNumber(velocityKms(cursor.highHz, cursor.restFrequencyHz), 1)} km/s`,
                ],
                [
                  "LSR velocity",
                  lsr === null
                    ? "—"
                    : `${formatNumber(lsrVelocityKms(cursor.lowHz, cursor.restFrequencyHz, lsr), 1)} to ${formatNumber(lsrVelocityKms(cursor.highHz, cursor.restFrequencyHz, lsr), 1)} km/s`,
                ],
                ["Mean power", cursor.meanPower === null ? "…" : formatPower(cursor.meanPower, cursor.unit)],
              ]}
            />
            <p className="field-hint">
              Zoom the spectrum to choose the range; point at it to read single channels. The LSR velocity is for where the dish
              points now.
            </p>
          </>
        ) : (
          <p className="muted">Shown once a spectrum is plotted.</p>
        )}
      </InspectorSection>

      <InspectorSection key={`target-${reveal}`} title="Target" defaultOpen={opens(TARGET_KEYS)}>
        <div className="section-help">
          <HelpTip label="About the target and pointing">
            <p>Azimuth: from north towards east; south is 180°. Elevation: above the horizon, 0 to 90.</p>
            <p>
              Fixed: the dish stays put and the sky drifts through the beam. Enter a target to see when it crosses the
              meridian and the elevation to set for it.
            </p>
            <p>Tracking: turn the dish to the azimuth and elevation shown; they follow the target every second.</p>
          </HelpTip>
        </div>
        <TextField id="live-target" label="Name" placeholder="Cygnus, l = 80°" {...field("targetName")} />
        <CheckboxField
          id="live-reference"
          label="Reference recording (off-source, for bandpass)"
          checked={form.reference !== "off"}
          onChange={(checked) => set("reference")(checked ? "on" : "off")}
          disabled={locked}
        />
        <SelectField id="live-mode" label="Mount" options={MODE_OPTIONS} {...field("mode")} />
        {form.mode === "fixed" && (
          <div className="inspector-pair">
            <TextField id="live-azimuth" label="Azimuth" kind="decimal" unit="°" {...field("azimuth")} />
            <TextField id="live-elevation" label="Elevation" kind="decimal" unit="°" {...field("elevation")} />
          </div>
        )}
        <SelectField id="live-frame" label={form.mode === "fixed" ? "Target (optional)" : "Target"} options={FRAME_OPTIONS} {...field("targetFrame")} />
        <div className="inspector-pair">
          <TextField id="live-target-lon" label={form.targetFrame === "galactic" ? "l" : "RA"} kind="decimal" unit="°" {...field("targetLon")} />
          <TextField id="live-target-lat" label={form.targetFrame === "galactic" ? "b" : "Dec"} kind="decimal" unit="°" {...field("targetLat")} />
        </div>
        <PointingHelper form={form} pointing={pointing} />
        <SuggestedReference state={reference} locked={locked} onTrack={onTrackReference} />
      </InspectorSection>

      <InspectorSection key={`receiver-${reveal}`} title="Receiver" defaultOpen={opens(RECEIVER_KEYS)}>
        <TextField id="live-sample-rate" label="Sample rate" kind="decimal" unit="MHz" {...field("sampleRate")} />
        <SelectField id="live-channels" label="Channels" options={CHANNEL_OPTIONS} {...field("channels")} />
        <TextField id="live-rest" label="Rest frequency" kind="decimal" unit="MHz" hint="Sets the km/s axis and the rest line." {...field("restFrequency")} />
        {form.restFrequency !== HI_REST_MHZ && (
          <button type="button" className="link" onClick={() => set("restFrequency")(HI_REST_MHZ)} disabled={locked}>
            Use the HI line ({HI_REST_MHZ} MHz)
          </button>
        )}
      </InspectorSection>

      <InspectorSection key={`more-${reveal}`} title="More settings" defaultOpen={opens(MORE_KEYS, false)}>
        <TextAreaField id="live-notes" label="Notes" maxLength={4000} {...field("notes")} />
        <TextField
          id="live-duration"
          label="Total duration"
          kind="decimal"
          unit="min"
          hint="Leave empty to record until you stop or the file reaches 50 MB"
          {...field("durationMin")}
        />

        <h3 className="inspector-subhead">Site</h3>
        <div className="inspector-pair">
          <TextField id="live-latitude" label="Latitude" kind="decimal" unit="°" hint="North positive" {...field("latitude")} />
          <TextField id="live-longitude" label="Longitude" kind="decimal" unit="°" hint="East positive" {...field("longitude")} />
        </div>
        <TextField id="live-height" label="Height" kind="decimal" unit="m" {...field("height")} />
        <p className="field-hint">
          The default is Denizli, Türkiye; longitude and height are approximate. <span className="tag">U</span> Enter your own
          site; it is remembered for the next observation.
        </p>

        <h3 className="inspector-subhead">Hardware</h3>
        <Readout
          rows={[
            [
              "Dish",
              `${dish.dish ? `${dish.dish}, ` : ""}${formatInput(dish.dishDiameterM)} m, beam ${beamDeg === null ? "…" : degrees(beamDeg, 1)}, η_mb ${formatInput(dish.mainBeamEfficiency)}`,
            ],
          ]}
        />
        <button type="button" className="link" onClick={onOpenDish}>
          Change on the Dish page
        </button>
        <TextField id="live-feed" label="Feed" placeholder="cantenna, 150 mm" {...field("feed")} />
        <TextField id="live-lna" label="LNA" placeholder="SAWbird+ H1" {...field("lna")} />
        <TextField id="live-sdr" label="SDR" placeholder="RTL-SDR Blog V4" {...field("sdr")} />
        <TextField id="live-device" label="Device name" hint="The computer that records the observation" {...field("deviceName")} />

        {!sdr && (
          <>
            <h3 className="inspector-subhead">Synthetic source</h3>
            <SelectField id="live-sky" label="Sky model" options={skyOptions} {...field("sky")} />
            {coarse && (
              <p className="field-hint">
                No installed sky pack is fine enough for a {formatInput(dish.dishDiameterM)} m dish; the sky keeps the pack's
                coarser resolution. See Data packs.
              </p>
            )}
            {skyPack ? (
              <p className="field-hint">
                The line is T_A = η_mb · T_B, with the dish's main-beam efficiency from the Dish page. The built-in components are
                not used with a data pack.
              </p>
            ) : (
              hiCubes.length === 0 && (
                <p className="field-hint">Install the HI4PI pack on the Data packs page to record the real HI sky.</p>
              )
            )}
            <TextField id="live-tsys" label="System temperature" kind="decimal" unit="K" {...field("systemTemperature")} />
            <SelectField id="live-rfi" label="Interference" options={RFI_OPTIONS} {...field("rfi")} />
            {form.rfi === "on" && (
              <>
                <TextField
                  id="live-carrier-offset"
                  label="Carrier offset"
                  kind="decimal"
                  unit="kHz"
                  hint="From the center frequency; leave empty for no carrier"
                  {...field("carrierOffset")}
                />
                <TextField id="live-carrier-k" label="Carrier power" kind="decimal" unit="× noise" {...field("carrierK")} />
                <div className="inspector-pair">
                  <TextField id="live-burst-rate" label="Bursts" kind="decimal" unit="/min" {...field("burstsPerMinute")} />
                  <TextField id="live-burst-duration" label="Burst length" kind="decimal" unit="s" {...field("burstDuration")} />
                </div>
                <TextField id="live-burst-width" label="Burst width" kind="decimal" unit="kHz" {...field("burstWidth")} />
                <TextField id="live-burst-k" label="Burst power" kind="decimal" unit="× noise" {...field("burstK")} />
              </>
            )}
          </>
        )}
      </InspectorSection>
    </>
  );
}

const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** Column density as "7.21 × 10¹⁹ cm⁻²". */
export function formatColumn(nHiCm2: number): string {
  const [mantissa, exponent] = nHiCm2.toExponential(2).split("e");
  const power = [...String(Math.abs(Number(exponent)))].map((digit) => SUPERSCRIPT[Number(digit)]).join("");
  return `${mantissa} × 10${Number(exponent) < 0 ? "⁻" : ""}${power} cm⁻²`;
}

/** The sky direction at a similar elevation where the data pack's hydrogen is weakest, to point at for a reference recording. */
function SuggestedReference({ state, locked, onTrack }: { state: ReferenceState; locked: boolean; onTrack: (s: ReferenceSuggestion) => void }) {
  if (state.kind === "off") return null;
  return (
    <div className="helper">
      <p className="field-hint">Suggested reference</p>
      {state.kind === "noPack" && (
        <p className="field-hint">Install an HI data pack on the Data packs page to get a suggested reference direction.</p>
      )}
      {state.kind === "loading" && <p className="field-hint">Looking for the direction…</p>}
      {state.kind === "none" && (
        <p className="field-hint">No direction at a similar elevation stays above 10° for the next 15 minutes.</p>
      )}
      {state.kind === "message" && <p className="field-hint">{state.text}</p>}
      {state.kind === "error" && <p className="field-error">{state.message}</p>}
      {state.kind === "ready" && (
        <>
          <p className="helper-value">
            az {degrees(state.suggestion.azDeg, 0)}, el {degrees(state.suggestion.elDeg, 1)}
          </p>
          <Readout
            rows={[
              ["Galactic", `l ${degrees(state.suggestion.lDeg, 1)}, b ${degrees(state.suggestion.bDeg, 1)}`],
              ["W = ∫T_B dv", `${formatNumber(state.suggestion.wKKms, 1)} K km/s`],
              ["N_HI (optically thin)", formatColumn(state.suggestion.nHiCm2)],
            ]}
          />
          <p className="field-hint">
            The weakest hydrogen in {state.pack} among the directions visible now within 10° of the target's elevation, at least
            10° above the horizon for 15 minutes. Point there before or after the target and take a short reference recording.
            N_HI = 1.823 × 10¹⁸ · W (Dickey and Lockman 1990). Refreshed once a minute.
          </p>
          <button type="button" className="btn compact" onClick={() => onTrack(state.suggestion)} disabled={locked}>
            Track this reference
          </button>
        </>
      )}
    </div>
  );
}

/** Where the dish points now, notes on the target, and what to set: az/el when tracking, the meridian transit when fixed. */
function PointingHelper({ form, pointing }: { form: LiveForm; pointing: PointingState }) {
  const { dish, target, error } = pointing;
  const latitudeDeg = parseNumber(form.latitude) ?? 0;
  const transit = form.mode === "fixed" ? target?.transit : null;

  return (
    <>
      {error && <p className="field-hint">{error}</p>}
      {dish && (
        <Readout
          rows={[
            ["Dish points at", `l ${degrees(dish.current.lDeg, 1)}, b ${degrees(dish.current.bDeg, 1)}`],
            ["Sidereal time", formatClock(dish.lstDeg * 240)],
            ["From the Sun", degrees(dish.sunSeparationDeg, 0)],
            ["LSR correction", `${signed(dish.lsrCorrectionKms, 2)} km/s`],
          ]}
        />
      )}
      {pointingNotes(target, latitudeDeg).map((note) => (
        <p className="inspector-note" key={note}>
          {note}
        </p>
      ))}
      {/* Below the horizon (or never rising) the az/el is no instruction; the note above says why. */}
      {form.mode === "tracking" && target && !target.belowHorizon && (
        <div className="helper">
          <p className="field-hint">Point the dish at</p>
          <p className="helper-value">
            az {degrees(target.current.azDeg, 1)}, el {degrees(target.current.elDeg, 1)}
          </p>
          <p className="field-hint">Updated every second; apply by hand until mount control is available.</p>
        </div>
      )}
      {form.mode === "fixed" && !target && !error && <p className="field-hint">Enter a target to see when it crosses the meridian.</p>}
      {target && transit && (
        <div className="helper">
          <p className="field-hint">Meridian transit</p>
          <p className="helper-value">
            el {degrees(transit.elevationDeg, 1)} at az {meridianAzimuthDeg(target.current.decDeg, latitudeDeg)}° (
            {meridianAzimuthDeg(target.current.decDeg, latitudeDeg) === 180 ? "south" : "north"})
          </p>
          <p className="field-hint">
            {formatDateTime(new Date(transit.unixS * 1000).toISOString())}, local time. Set this elevation on the meridian; the
            target drifts through the beam then.
          </p>
        </div>
      )}
    </>
  );
}
