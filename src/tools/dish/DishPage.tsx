/** The user's dish: the one dish this computer observes with. New recordings and the app's calculations use it. */

import { useEffect, useState } from "react";
import { describeError } from "../../auth/messages";
import { TextField } from "../../components/Field";
import { insideTauri, type DishOutput } from "../../lib/api";
import { formatNumber } from "../../lib/format";
import type { Hardware } from "../../lib/observation";
import { useNav } from "../../nav";
import { observeSettingsGet } from "../../observe/api";
import type { PackRow } from "../../packs/packs";
import { recommendRow } from "../../packs/suitability";
import { usePacksContext } from "../../packs/usePacks";
import { computeDish, DISH_CALCULATOR_ID, dishForm, saveDish, type DishErrors, type DishForm, type DishKey } from "./dish";

const FIELDS: { key: DishKey; label: string; unit?: string; hint?: string; placeholder?: string }[] = [
  { key: "dish", label: "Name", placeholder: "PAU 4 m" },
  { key: "dishDiameterM", label: "Diameter", unit: "m", hint: "0.3 to 100 m" },
  { key: "fOverD", label: "f/D", hint: "Focal length divided by diameter, 0.20 to 1.00" },
  { key: "surfaceRmsMm", label: "Surface RMS", unit: "mm", hint: "RMS error of the surface; sets the surface efficiency" },
  { key: "apertureEfficiency", label: "Aperture efficiency", hint: "Above 0, at most 1; sets the gain" },
  { key: "mainBeamEfficiency", label: "Main-beam efficiency", hint: "Above 0, at most 1; T_A = η_mb · T_B" },
];

type Note = { kind: "ok" | "error"; text: string };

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
  /** The Data packs row recommended for the saved dish; `null` without an HI sky pack, `undefined` while the packs are listed. */
  pack: { row: PackRow; serves: boolean } | null | undefined;
  onOpenPacks: () => void;
};

function packText(pack: { row: PackRow; serves: boolean } | null): string {
  if (!pack) return "No HI sky pack is installed or offered by the server.";
  const state = pack.row.installed ? "installed" : "not installed";
  return pack.serves
    ? `Recommended sky pack: ${pack.row.name} (${state}).`
    : `No sky pack is fine enough for this dish; ${pack.row.name} comes closest (${state}).`;
}

export function DishView({ form, errors, output, failure, saving, note, onChange, onSave, onOpenCalculator, pack, onOpenPacks }: ViewProps) {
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
                unit={field.unit}
                hint={field.hint}
                placeholder={field.placeholder}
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

            <section className="panel" aria-labelledby="dish-page-pack">
              <h2 id="dish-page-pack">Sky model</h2>
              {pack === undefined ? <p className="muted">Checking the data packs…</p> : <p>{packText(pack)}</p>}
              <p className="field-hint">
                For the saved dish. Live observation and processing start with the best installed pack unless you choose
                another.
              </p>
              <div className="actions">
                <button type="button" className="btn" onClick={onOpenPacks}>
                  Open Data packs
                </button>
              </div>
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
  const packs = usePacksContext();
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
    // Values of the previous dish do not stay on screen while the new ones are computed.
    setOutput(null);
    setFailure(null);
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
      onOpenCalculator={() => nav(DISH_CALCULATOR_ID)}
      pack={packs.listed && saved ? recommendRow(packs.rows, saved.dishDiameterM) : undefined}
      onOpenPacks={() => nav("packs")}
    />
  );
}
