import type { DishInput, DishOutput } from "../../lib/api";

export type InputField = {
  key: keyof DishInput;
  label: string;
  unit?: string;
  hint?: string;
};

export const INPUT_FIELDS: InputField[] = [
  { key: "diameterM", label: "Diameter (D)", unit: "m" },
  { key: "fOverD", label: "f/D", hint: "Focal length divided by diameter, 0.20 to 1.00" },
  { key: "ribCount", label: "Number of ribs (N)" },
  { key: "hubRadiusM", label: "Hub radius (r₀)", unit: "m", hint: "Where the ribs start" },
  { key: "tableStepMm", label: "Table step", unit: "mm" },
  { key: "frequencyMhz", label: "Frequency", unit: "MHz" },
  { key: "surfaceRmsMm", label: "Surface error (ε, rms)", unit: "mm", hint: "Estimate; affects only the surface efficiency" },
  { key: "apertureEfficiency", label: "Aperture efficiency (η)", hint: "Affects only the gain" },
];

/** Source tag: S28, Ruze (1966); C, computed in this project. */
export type SourceTag = "C" | "S28";

export type OutputRow = {
  label: string;
  value: (o: DishOutput) => number;
  digits: number;
  unit: string;
  formula: string;
  tag: SourceTag;
  note?: string;
};

export type OutputGroup = { title: string; rows: OutputRow[] };

export const OUTPUT_GROUPS: OutputGroup[] = [
  {
    title: "Geometry",
    rows: [
      { label: "Focal length", value: (o) => o.focalLengthM * 1000, digits: 0, unit: "mm", formula: "f = (f/D)·D", tag: "C" },
      { label: "Dish depth", value: (o) => o.depthMm, digits: 1, unit: "mm", formula: "z(R) = R²/(4f)", tag: "C" },
      { label: "Focus-to-rim angle", value: (o) => o.edgeAngleDeg, digits: 1, unit: "°", formula: "ψ₀ = 2·atan(D/(4f))", tag: "C" },
      { label: "Surface area", value: (o) => o.surfaceAreaM2, digits: 2, unit: "m²", formula: "(πR/6h²)·[(R²+4h²)^1.5 − R³]", tag: "C" },
    ],
  },
  {
    title: "Ribs",
    rows: [
      { label: "Rib length", value: (o) => o.ribLengthM * 1000, digits: 1, unit: "mm", formula: "s(R) − s(r₀)", tag: "C" },
      { label: "Angle between ribs", value: (o) => o.ribSpacingDeg, digits: 2, unit: "°", formula: "360°/N", tag: "C" },
      { label: "Rib spacing at the rim", value: (o) => o.rimChordM * 1000, digits: 1, unit: "mm", formula: "2R·sin(π/N)", tag: "C" },
      {
        label: "Largest deviation at the rim",
        value: (o) => o.gorePeakDeviationMm,
        digits: 1,
        unit: "mm",
        formula: "R²·sin²(π/N)/(4f)",
        tag: "C",
        note: "An upper estimate that assumes the surface between ribs stays flat. Not the same as the surface rms error.",
      },
    ],
  },
  {
    title: "Radio",
    rows: [
      { label: "Wavelength", value: (o) => o.wavelengthMm, digits: 1, unit: "mm", formula: "λ = c/ν", tag: "C" },
      { label: "Beamwidth", value: (o) => o.beamwidthDeg, digits: 2, unit: "°", formula: "70·λ/D", tag: "C" },
      { label: "Gain", value: (o) => o.gainDbi, digits: 1, unit: "dBi", formula: "η·(πD/λ)²", tag: "C" },
      { label: "Surface efficiency", value: (o) => o.ruzeEfficiency, digits: 2, unit: "", formula: "exp(−(4πε/λ)²)", tag: "S28" },
    ],
  },
];
