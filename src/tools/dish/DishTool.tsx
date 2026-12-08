import { useEffect, useMemo, useState } from "react";
import {
  dishCompute,
  dishDefaults,
  dishExportCsv,
  insideTauri,
  type DishInput,
  type DishOutput,
  type FieldError,
} from "../../lib/api";
import { formatInput, formatNumber, parseNumber } from "../../lib/format";
import { useNav } from "../../nav";
import { observeSettingsGet } from "../../observe/api";
import { dishInput } from "./DishPage";
import { INPUT_FIELDS, OUTPUT_GROUPS } from "./fields";
import { RibProfile } from "./RibProfile";

type Texts = Record<keyof DishInput, string>;
type Messages = Partial<Record<keyof DishInput, string>>;
type ExportNote = { kind: "ok" | "error"; text: string };

const COMPUTE_DELAY_MS = 120;

function toTexts(input: DishInput): Texts {
  const texts = {} as Texts;
  for (const field of INPUT_FIELDS) texts[field.key] = formatInput(input[field.key]);
  return texts;
}

/** Parses the form; every field that cannot be read gets an error message. */
function parseTexts(texts: Texts): { input: DishInput | null; errors: Messages } {
  const input = {} as DishInput;
  const errors: Messages = {};
  for (const field of INPUT_FIELDS) {
    const value = parseNumber(texts[field.key]);
    if (value === null) errors[field.key] = "Enter a number (for example 0.40).";
    else input[field.key] = value;
  }
  return { input: Object.keys(errors).length === 0 ? input : null, errors };
}

/** Dish calculator: a design tool opened from the Dish page; it never changes the saved dish. */
export function DishTool() {
  const nav = useNav();
  const [defaults, setDefaults] = useState<DishInput | null>(null);
  const [texts, setTexts] = useState<Texts | null>(null);
  const [result, setResult] = useState<{ input: DishInput; output: DishOutput } | null>(null);
  const [serverErrors, setServerErrors] = useState<FieldError[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<ExportNote | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!insideTauri()) {
      setFailure("This page runs inside the desktop app. Start it with `pnpm app:dev`.");
      return;
    }
    // Starts from the user's dish when the settings can be read.
    Promise.all([dishDefaults(), observeSettingsGet().catch(() => null)])
      .then(([input, settings]) => {
        setDefaults(input);
        setTexts(toTexts(settings ? dishInput(input, settings.hardware) : input));
      })
      .catch((error: unknown) => setFailure(`Could not load default values: ${String(error)}`));
  }, []);

  const parsed = useMemo(() => (texts ? parseTexts(texts) : { input: null, errors: {} }), [texts]);

  useEffect(() => {
    const input = parsed.input;
    if (!input) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      dishCompute(input)
        .then((computed) => {
          if (cancelled) return;
          if (computed.ok) {
            setResult({ input, output: computed.output });
            setServerErrors([]);
          } else {
            setServerErrors(computed.errors);
          }
          setFailure(null);
        })
        .catch((error: unknown) => {
          if (!cancelled) setFailure(`Calculation failed: ${String(error)}`);
        });
    }, COMPUTE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [parsed.input]);

  const messages: Messages = { ...parsed.errors };
  if (parsed.input) {
    for (const error of serverErrors) {
      const key = error.field as keyof DishInput;
      if (!(key in messages)) messages[key] = error.message;
    }
  }
  const hasErrors = Object.keys(messages).length > 0;

  const exportCsv = async () => {
    if (!result) return;
    setExporting(true);
    setExportNote(null);
    try {
      const path = await dishExportCsv(result.input);
      if (path) setExportNote({ kind: "ok", text: `Saved: ${path}` });
    } catch (error) {
      setExportNote({ kind: "error", text: `Could not save: ${String(error)}` });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="tool">
      <header className="tool-head">
        <p>
          <button type="button" className="link" onClick={() => nav("dish")}>
            Back to Dish
          </button>
        </p>
        <h1>Dish calculator</h1>
        <p className="lead">
          Enter the diameter, the f/D ratio and the number of ribs. The tool gives the focal length, the rib length and a
          cutting table for making templates in the workshop. It starts from your dish; what you change here does not change
          it.
        </p>
      </header>

      {failure && (
        <p className="banner error" role="alert">
          {failure}
        </p>
      )}

      {texts && (
        <div className="tool-body">
          <form className="panel form" onSubmit={(event) => event.preventDefault()} noValidate>
            <h2>Inputs</h2>
            {INPUT_FIELDS.map((field) => {
              const message = messages[field.key];
              const inputId = `dish-${field.key}`;
              return (
                <div className={`field${message ? " invalid" : ""}`} key={field.key}>
                  <label htmlFor={inputId}>{field.label}</label>
                  <div className="control">
                    <input
                      id={inputId}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      value={texts[field.key]}
                      aria-invalid={message ? true : undefined}
                      aria-describedby={message ? `${inputId}-error` : field.hint ? `${inputId}-hint` : undefined}
                      onChange={(event) => setTexts({ ...texts, [field.key]: event.target.value })}
                    />
                    {field.unit && <span className="unit">{field.unit}</span>}
                  </div>
                  {message ? (
                    <p className="field-error" id={`${inputId}-error`}>
                      {message}
                    </p>
                  ) : (
                    field.hint && (
                      <p className="field-hint" id={`${inputId}-hint`}>
                        {field.hint}
                      </p>
                    )
                  )}
                </div>
              );
            })}
            <button
              type="button"
              className="btn"
              disabled={!defaults}
              onClick={() => defaults && setTexts(toTexts(defaults))}
            >
              Reset to defaults
            </button>
          </form>

          <div className="results">
            {hasErrors && result && (
              <p className="banner" role="status">
                Some inputs need fixing. The results below belong to the last valid input.
              </p>
            )}

            {result && (
              <div className={hasErrors ? "stale" : undefined}>
                <section className="panel" aria-labelledby="dish-profile-title">
                  <h2 id="dish-profile-title">Cross-section</h2>
                  <RibProfile input={result.input} output={result.output} />
                </section>

                <section className="panel" aria-labelledby="dish-numbers-title">
                  <h2 id="dish-numbers-title">Results</h2>
                  <div className="groups">
                    {OUTPUT_GROUPS.map((group) => (
                      <div className="group" key={group.title}>
                        <h3>{group.title}</h3>
                        <dl>
                          {group.rows.map((row) => (
                            <div className="out-row" key={row.label}>
                              <dt>{row.label}</dt>
                              <dd>
                                <span className="out-value">
                                  {formatNumber(row.value(result.output), row.digits)}
                                  {row.unit && (
                                    <span className="out-unit">
                                      {row.unit === "°" ? "" : " "}
                                      {row.unit}
                                    </span>
                                  )}
                                </span>
                                <span className="out-formula">
                                  <code>{row.formula}</code>
                                  <span className={`tag tag-${row.tag === "C" ? "h" : "k"}`}>{row.tag}</span>
                                </span>
                                {row.note && <span className="out-note">{row.note}</span>}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                  </div>
                  <p className="legend">
                    <span className="tag tag-h">C</span> computed in this project
                    <span className="tag tag-k">S28</span> Ruze 1966, Proc. IEEE 54(4)
                  </p>
                </section>

                <section className="panel" aria-labelledby="dish-table-title">
                  <div className="table-head">
                    <div>
                      <h2 id="dish-table-title">Rib cutting table</h2>
                      <p className="muted">
                        {result.output.ribTable.length} rows. r is the distance from the axis, z the depth at that point,
                        and arc the length along the rib measured from the hub.
                      </p>
                    </div>
                    <button type="button" className="btn primary" disabled={hasErrors || exporting} onClick={exportCsv}>
                      {exporting ? "Saving…" : "Save as CSV"}
                    </button>
                  </div>
                  {exportNote && (
                    <p className={`banner${exportNote.kind === "error" ? " error" : " ok"}`} role="status">
                      {exportNote.text}
                    </p>
                  )}
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">r (mm)</th>
                          <th scope="col">z (mm)</th>
                          <th scope="col">slope (°)</th>
                          <th scope="col">arc from hub (mm)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.output.ribTable.map((row) => (
                          <tr key={row.rMm}>
                            <td>{formatNumber(row.rMm, 1)}</td>
                            <td>{formatNumber(row.zMm, 2)}</td>
                            <td>{formatNumber(row.slopeDeg, 2)}</td>
                            <td>{formatNumber(row.arcFromHubMm, 1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
