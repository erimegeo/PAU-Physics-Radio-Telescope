/** Form field with label, input, unit, hint and error message. */

import type { ReactNode } from "react";

type Common = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: string;
  disabled?: boolean;
};

function describedBy(id: string, hint: ReactNode, error: string | undefined) {
  return error ? `${id}-error` : hint ? `${id}-hint` : undefined;
}

function Below({ id, hint, error }: { id: string; hint?: ReactNode; error?: string }) {
  if (error) {
    return (
      <p className="field-error" id={`${id}-error`}>
        {error}
      </p>
    );
  }
  if (!hint) return null;
  return (
    <p className="field-hint" id={`${id}-hint`}>
      {hint}
    </p>
  );
}

type TextFieldProps = Common & {
  /** `decimal` selects a numeric keyboard on touch devices. */
  kind?: "text" | "decimal" | "email" | "password";
  unit?: string;
  autoComplete?: string;
  placeholder?: string;
};

export function TextField({ id, label, value, onChange, hint, error, disabled, kind = "text", unit, autoComplete = "off", placeholder }: TextFieldProps) {
  return (
    <div className={`field${error ? " invalid" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className={`control${kind === "decimal" ? "" : " text"}`}>
        <input
          id={id}
          type={kind === "decimal" ? "text" : kind}
          inputMode={kind === "decimal" ? "decimal" : undefined}
          autoComplete={autoComplete}
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, hint, error)}
          onChange={(event) => onChange(event.target.value)}
        />
        {unit && <span className="unit">{unit}</span>}
      </div>
      <Below id={id} hint={hint} error={error} />
    </div>
  );
}

type SelectFieldProps = Common & { options: { value: string; label: string; disabled?: boolean }[] };

export function SelectField({ id, label, value, onChange, hint, error, disabled, options }: SelectFieldProps) {
  return (
    <div className={`field${error ? " invalid" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className="control text">
        <select
          id={id}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, hint, error)}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <Below id={id} hint={hint} error={error} />
    </div>
  );
}

type CheckboxFieldProps = { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void; hint?: ReactNode; disabled?: boolean };

export function CheckboxField({ id, label, checked, onChange, hint, disabled }: CheckboxFieldProps) {
  return (
    <div className="field check-field">
      <label htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(event) => onChange(event.target.checked)} />
        <span>{label}</span>
      </label>
      <Below id={id} hint={hint} />
    </div>
  );
}

type TextAreaFieldProps = Common & { rows?: number; maxLength?: number };

export function TextAreaField({ id, label, value, onChange, hint, error, disabled, rows = 3, maxLength }: TextAreaFieldProps) {
  return (
    <div className={`field${error ? " invalid" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className="control text">
        <textarea
          id={id}
          rows={rows}
          maxLength={maxLength}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, hint, error)}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <Below id={id} hint={hint} error={error} />
    </div>
  );
}
