/** The user's dish in the settings: its form, saving it, and its values from the dish calculation. */

import { dishCompute, dishDefaults, type DishInput, type DishOutput } from "../../lib/api";
import { formatInput, parseNumber } from "../../lib/format";
import type { Hardware } from "../../lib/observation";
import { observeSettingsUpdate, type Settings } from "../../observe/api";
import { NUMBER_MESSAGE } from "../../observe/liveForm";

/** Page id of the dish calculator; it lives here so the Dish page can open it without importing the registry. */
export const DISH_CALCULATOR_ID = "dish-calculator";

/** The Dish page's fields, named as in `Hardware`; the Dish page owns exactly these settings. */
export type DishKey = "dish" | "dishDiameterM" | "fOverD" | "surfaceRmsMm" | "apertureEfficiency" | "mainBeamEfficiency";
export type DishForm = Record<DishKey, string>;
export type DishErrors = Partial<Record<DishKey, string>>;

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
  const number = (key: Exclude<DishKey, "dish">): number => {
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
