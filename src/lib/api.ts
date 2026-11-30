/** TypeScript counterparts of the Rust commands. Field names match `rt-core` exactly. */

import { invoke, isTauri } from "@tauri-apps/api/core";

export type DishInput = {
  diameterM: number;
  fOverD: number;
  ribCount: number;
  hubRadiusM: number;
  tableStepMm: number;
  frequencyMhz: number;
  surfaceRmsMm: number;
  apertureEfficiency: number;
};

export type RibRow = {
  rMm: number;
  zMm: number;
  slopeDeg: number;
  arcFromHubMm: number;
};

export type DishOutput = {
  wavelengthMm: number;
  focalLengthM: number;
  depthMm: number;
  edgeAngleDeg: number;
  ribLengthM: number;
  ribSpacingDeg: number;
  rimChordM: number;
  gorePeakDeviationMm: number;
  surfaceAreaM2: number;
  beamwidthDeg: number;
  gainDbi: number;
  ruzeEfficiency: number;
  ribTable: RibRow[];
};

export type FieldError = { field: keyof DishInput | string; message: string };

export type ComputeResult =
  | { ok: true; output: DishOutput }
  | { ok: false; errors: FieldError[] };

/** Is the app running inside a Tauri window? Commands do not work when it is opened in a browser. */
export const insideTauri = isTauri;

export function dishDefaults(): Promise<DishInput> {
  return invoke<DishInput>("dish_defaults");
}

export async function dishCompute(input: DishInput): Promise<ComputeResult> {
  try {
    return { ok: true, output: await invoke<DishOutput>("dish_compute", { input }) };
  } catch (error) {
    if (Array.isArray(error)) return { ok: false, errors: error as FieldError[] };
    throw error;
  }
}

/** Returns the path of the saved file, or `null` if the user cancelled. */
export function dishExportCsv(input: DishInput): Promise<string | null> {
  return invoke<string | null>("dish_export_csv", { input });
}
