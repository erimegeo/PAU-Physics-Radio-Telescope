/**
 * Which dishes an HI data pack serves, by the rule of `rt_core::sky::smoothing_kernel_deg`: the sky model
 * smooths a pack of resolution θ_p to the beam θ_b with a Gaussian kernel of FWHM k = √(θ_b² − θ_p²) only
 * when σ_k = k / (2√(2 ln 2)) is at least the grid step h = max(|Δl|, |Δb|); otherwise it keeps the pack's
 * coarser resolution. The rt-core test `pack_limit_matches_the_typescript_rule` holds the two rules together.
 */

import { HI_REST_HZ } from "../lib/observation";
import type { PackHeader } from "./api";
import type { PackRow } from "./packs";

export { HI_REST_HZ };

/** k in θ_b = k·λ/D (deg); `rt-core::constants::BEAMWIDTH_FACTOR_DEG`. */
export const BEAMWIDTH_FACTOR_DEG = 70;
const C = 299_792_458;
/** FWHM of a Gaussian over its σ, 2√(2 ln 2). */
const FWHM_PER_SIGMA = 2 * Math.sqrt(2 * Math.LN2);

/** Half-power beam width θ_b = k·λ/D (deg) of a dish of `diameterM` at `restHz`; `rt_core::sky::beam_fwhm_deg`. */
export function beamFwhmDeg(diameterM: number, restHz: number = HI_REST_HZ): number {
  return (BEAMWIDTH_FACTOR_DEG * (C / restHz)) / diameterM;
}

/** Grid step h and resolution θ_p of a pack (deg); NaN for a header without them. */
function scale(header: PackHeader): { stepDeg: number; fwhmDeg: number } {
  const grid = header?.grid;
  return { stepDeg: Math.max(Math.abs(grid?.dlDeg), Math.abs(grid?.dbDeg)), fwhmDeg: Number(header?.resolution?.fwhmDeg) };
}

/** Largest dish the pack serves (m): σ_k equals h at θ_b = √((2√(2 ln 2)·h)² + θ_p²). */
export function maxDishDiameterM(header: PackHeader, restHz: number = HI_REST_HZ): number {
  const { stepDeg, fwhmDeg } = scale(header);
  return beamFwhmDeg(1, restHz) / Math.hypot(FWHM_PER_SIGMA * stepDeg, fwhmDeg);
}

/** Whether the sky model smooths this pack to the beam of a dish of `diameterM`, as `smoothing_kernel_deg` decides. */
export function packServesDish(header: PackHeader, diameterM: number, restHz: number = HI_REST_HZ): boolean {
  const { stepDeg, fwhmDeg } = scale(header);
  const kernel = Math.sqrt(Math.max(beamFwhmDeg(diameterM, restHz) ** 2 - fwhmDeg ** 2, 0));
  return kernel / FWHM_PER_SIGMA >= stepDeg;
}

/**
 * The HI cube for a dish of `diameterM`: the smallest that serves it (all give the same sky), else the one
 * serving the largest dish, with `serves: false`; `null` without an HI cube.
 */
export function recommendPack<T extends { kind: string; header: PackHeader; sizeBytes: number }>(
  packs: T[],
  diameterM: number,
): { pack: T; serves: boolean } | null {
  // A header without grid or resolution gives NaN; such a pack is left out.
  const cubes = packs.filter((pack) => pack.kind === "hi-cube" && Number.isFinite(maxDishDiameterM(pack.header)));
  const serving = cubes.filter((pack) => packServesDish(pack.header, diameterM)).sort((a, b) => a.sizeBytes - b.sizeBytes);
  if (serving.length > 0) return { pack: serving[0], serves: true };
  const finest = cubes.reduce<T | null>(
    (best, pack) => (best === null || maxDishDiameterM(pack.header) > maxDishDiameterM(best.header) ? pack : best),
    null,
  );
  return finest && { pack: finest, serves: false };
}

/** The Data packs row recommended for the dish, judged by the installed pack's header and size, else the server's. */
export function recommendRow(rows: PackRow[], diameterM: number): { row: PackRow; serves: boolean } | null {
  const best = recommendPack(
    rows.flatMap((row) => {
      const pack = row.installed ?? row.server;
      return pack ? [{ ...pack, row }] : [];
    }),
    diameterM,
  );
  return best && { row: best.pack.row, serves: best.serves };
}
