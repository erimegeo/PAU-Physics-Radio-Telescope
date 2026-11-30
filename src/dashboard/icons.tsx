/** Single-colour line icons for the observation list; they inherit the text colour. */

const COMMON = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/** Copy on this computer. */
export function ComputerIcon() {
  return (
    <svg {...COMMON} className="icon">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  );
}

/** Copy on the server. */
export function ServerIcon() {
  return (
    <svg {...COMMON} className="icon">
      <rect x="4" y="3.5" width="16" height="7" rx="2" />
      <rect x="4" y="13.5" width="16" height="7" rx="2" />
      <path d="M8 7h.01M8 17h.01" strokeWidth={2.6} />
    </svg>
  );
}

/** Indeterminate progress; does not rotate when reduced motion is requested (the label beside it carries the state). */
export function Spinner() {
  return (
    <svg {...COMMON} className="icon spinner">
      <path d="M12 3a9 9 0 1 1-9 9" />
    </svg>
  );
}
