/** The user's dish: the one dish this computer observes with. New recordings and the app's calculations use it. */

import { useEffect, useState } from "react";
import { describeError } from "../../auth/messages";
import { TextField } from "../../components/Field";
import { dishCompute, dishDefaults, insideTauri, type DishInput, type DishOutput } from "../../lib/api";
import { formatInput, formatNumber, parseNumber } from "../../lib/format";
import type { Hardware } from "../../lib/observation";
import { useNav } from "../../nav";
import { observeSettingsGet, observeSettingsUpdate, type Settings } from "../../observe/api";
import { NUMBER_MESSAGE } from "../../observe/liveForm";

/** The page's fields, named as in `Hardware`; the Dish page owns exactly these settings. */
const FIELDS = [
  { key: "dish", label: "Name", placeholder: "PAU 4 m" },
  { key: "dishDiameterM", label: "Diameter", unit: "m", hint: "0.3 to 100 m" },
  { key: "fOverD", label: "f/D", hint: "Focal length divided by diameter, 0.20 to 1.00" },
  { key: "surfaceRmsMm", label: "Surface RMS", unit: "mm", hint: "RMS error of the surface; sets the surface efficiency" },
  { key: "apertureEfficiency", label: "Aperture efficiency", hint: "Above 0, at most 1; sets the gain" },
  { key: "mainBeamEfficiency", label: "Main-beam efficiency", hint: "Above 0, at most 1; T_A = η_mb · T_B" },
] as const;

type DishKey = (typeof FIELDS)[number]["key"];
type NumberKey = Exclude<DishKey, "dish">;
export type DishForm = Record<DishKey, string>;
export type DishErrors = Partial<Record<DishKey, string>>;
type Note = { kind: "ok" | "error"; text: string };

export function dishForm(hardware: Hardware): DishForm {
  return {
    dish: hardware.dish,
    dishDiameterM: formatInput(hardware.dishDiameterM),
    fOverD: formatInput(hardware.fOverD),
    surfaceRmsMm: formatInput(hardware.surfaceRmsMm),
    apertureEfficiency: formatInput(hardware.apertureEfficiency),
    mainBeamEfficiency: formatInput(hardware.mainBeamEfficiency),
  };
}

/** Calculator input for the user's dish; rib count, hub radius, table step and frequency (HI) from `defaults`. */
export function dishInput(defaults: DishInput, hardware: Hardware): DishInput {
  return {
    ...defaults,
    diameterM: hardware.dishDiameterM,
    fOverD: hardware.fOverD,
    surfaceRmsMm: hardware.surfaceRmsMm,
    apertureEfficiency: hardware.apertureEfficiency,
    // The hub changes none of the dish's values; kept inside the smallest dish (0.3 m) so the calculation runs.
    hubRadiusM: Math.min(defaults.hubRadiusM, hardware.dishDiameterM / 4),
  };
}

/** Focal length, depth, beam width, gain and surface efficiency of the dish, from `dish_compute`. */
export async function computeDish(hardware: Hardware): Promise<DishOutput> {
  const result = await dishCompute(dishInput(await dishDefaults(), hardware));
  if (!result.ok) throw new Error(result.errors.map((error) => error.message).join(" "));
  return result.output;
}

/** Saves the form's dish onto the settings as saved now; the Live page's fields stay as they are. */
export async function saveDish(form: DishForm): Promise<{ ok: true; settings: Settings } | { ok: false; errors: DishErrors; other: string[] }> {
  const errors: DishErrors = {};
  const number = (key: NumberKey): number => {
    const value = parseNumber(form[key]);
    if (value === null) errors[key] = NUMBER_MESSAGE;
    return value ?? 0;
  };
  const dish = {
    dish: form.dish.trim(),
    dishDiameterM: number("dishDiameterM"),
    fOverD: number("fOverD"),
    surfaceRmsMm: number("surfaceRmsMm"),
    apertureEfficiency: number("apertureEfficiency"),
    mainBeamEfficiency: number("mainBeamEfficiency"),
  };
  if (Object.keys(errors).length > 0) return { ok: false, errors, other: [] };

  const result = await observeSettingsUpdate((current) => ({ ...current, hardware: { ...current.hardware, ...dish } }));
  if (result.ok) return { ok: true, settings: result.value };
  const other: string[] = [];
  for (const error of result.errors) {
    const key = error.field.replace(/^hardware\./, "");
    if (key !== error.field && key in dish) errors[key as DishKey] ??= error.message;
    else other.push(error.message);
  }
  return { ok: false, errors, other };
}

type ViewProps = {
  /** `null` while the settings are read. */
  form: DishForm | null;
  errors: DishErrors;
  /** Derived values of the saved dish; `null` until computed. */
  output: DishOutput | null;
  failure: string | null;
  saving: boolean;
  note: Note | null;
  onChange: (key: DishKey, value: string) => void;
  onSave: () => void;
  onOpenCalculator: () => void;
};

export function DishView({ form, errors, output, failure, saving, note, onChange, onSave, onOpenCalculator }: ViewProps) {
  const derived: [string, string][] = output
    ? [
        ["Focal length", `${formatNumber(output.focalLengthM * 1000, 0)} mm`],
        ["Depth", `${formatNumber(output.depthMm, 1)} mm`],
        ["Beam width (HPBW)", `${formatNumber(output.beamwidthDeg, 1)}°`],
        ["Gain", `${formatNumber(output.gainDbi, 1)} dBi`],
        ["Surface efficiency (Ruze)", formatNumber(output.ruzeEfficiency, 2)],
      ]
    : [];

  return (
    <div className="tool">
      <header className="tool-head">
        <h1>Dish</h1>
        <p className="lead">
          The dish this computer observes with. Each new recording stores these values, and the app's calculations use them.
        </p>
      </header>

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      {form && (
        <div className="tool-body">
          <form
            className="panel form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              onSave();
            }}
          >
            <h2>Your dish</h2>
            {FIELDS.map((field) => (
              <TextField
                key={field.key}
                id={`dish-page-${field.key}`}
                label={field.label}
                kind={field.key === "dish" ? "text" : "decimal"}
                unit={"unit" in field ? field.unit : undefined}
                hint={"hint" in field ? field.hint : undefined}
                placeholder={"placeholder" in field ? field.placeholder : undefined}
                value={form[field.key]}
                error={errors[field.key]}
                disabled={saving}
                onChange={(value) => onChange(field.key, value)}
              />
            ))}
            <div className="actions">
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
            {note && (
              <p className={`banner ${note.kind}`} role={note.kind === "error" ? "alert" : "status"}>
                {note.text}
              </p>
            )}
          </form>

          <div className="results">
            <section className="panel" aria-labelledby="dish-page-derived">
              <h2 id="dish-page-derived">Derived values</h2>
              {output ? (
                <dl className="groups">
                  {derived.map(([label, value]) => (
                    <div className="out-row" key={label}>
                      <dt>{label}</dt>
                      <dd className="out-value">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="muted">Computing…</p>
              )}
              <p className="field-hint">Of the saved dish, at the HI line (1420.406 MHz).</p>
            </section>

            <section className="panel" aria-labelledby="dish-page-calculator">
              <h2 id="dish-page-calculator">Design a new dish</h2>
              <p className="muted">
                The calculator gives the focal length, rib profile and a cutting table. It starts from your dish; what you change
                there does not change it.
              </p>
              <div className="actions">
                <button type="button" className="btn" onClick={onOpenCalculator}>
                  Open dish calculator
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

export function DishPage() {
  const nav = useNav();
  const [form, setForm] = useState<DishForm | null>(null);
  /** The dish as saved; the derived values are computed from it. */
  const [saved, setSaved] = useState<Hardware | null>(null);
  const [errors, setErrors] = useState<DishErrors>({});
  const [output, setOutput] = useState<DishOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    if (!insideTauri()) {
      setFailure("This page runs inside the desktop app. Start it with `pnpm app:dev`.");
      return;
    }
    observeSettingsGet().then(
      (settings) => {
        setForm(dishForm(settings.hardware));
        setSaved(settings.hardware);
      },
      (error: unknown) => setFailure(`Could not load the settings: ${describeError(error)}`),
    );
  }, []);

  useEffect(() => {
    if (!saved) return;
    let cancelled = false;
    computeDish(saved).then(
      (computed) => !cancelled && setOutput(computed),
      (error: unknown) => !cancelled && setFailure(`Calculation failed: ${describeError(error)}`),
    );
    return () => {
      cancelled = true;
    };
  }, [saved]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setNote(null);
    try {
      const result = await saveDish(form);
      setErrors(result.ok ? {} : result.errors);
      if (result.ok) {
        setForm(dishForm(result.settings.hardware));
        setSaved(result.settings.hardware);
        setNote({ kind: "ok", text: "Saved. New recordings store this dish." });
      } else if (result.other.length > 0) {
        setNote({ kind: "error", text: result.other.join(" ") });
      }
    } catch (error) {
      setNote({ kind: "error", text: `Could not save: ${describeError(error)}` });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DishView
      form={form}
      errors={errors}
      output={output}
      failure={failure}
      saving={saving}
      note={note}
      onChange={(key, value) => {
        setForm((current) => (current ? { ...current, [key]: value } : current));
        setErrors((current) => ({ ...current, [key]: undefined }));
        setNote(null);
      }}
      onSave={() => void save()}
      onOpenCalculator={() => nav("dish-calculator")}
    />
  );
}
