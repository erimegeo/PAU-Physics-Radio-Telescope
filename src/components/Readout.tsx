import type { ReactNode } from "react";

/** Label and value rows of a workspace inspector. */
export function Readout({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="readout">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
