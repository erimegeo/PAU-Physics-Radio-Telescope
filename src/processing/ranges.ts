/**
 * Editing of the ON and reference ranges on the waterfall. Ranges are half-open spectrum index pairs
 * [start, end) in a recording of `n` spectra; the two kinds together never overlap, so moving or
 * resizing a range stops at its neighbours and at the ends of the recording.
 */

import type { SpectrumRange } from "./api";

export type BandKind = "on" | "ref";

/** Why "Add reference" is disabled when the ON ranges leave no gap. */
export const NO_REFERENCE_ROOM = "Shorten the ON range first to make room for a reference range.";
export type Bands = Record<BandKind, SpectrumRange[]>;
export type Band = { kind: BandKind; index: number };

/** The free interval around `band`: from the end of the range before it to the start of the one after it. */
function room(bands: Bands, band: Band, n: number): [number, number] {
  const [start, end] = bands[band.kind][band.index];
  let low = 0;
  let high = n;
  for (const kind of ["on", "ref"] as const) {
    bands[kind].forEach(([s, e], index) => {
      if (kind === band.kind && index === band.index) return;
      if (e <= start) low = Math.max(low, e);
      else if (s >= end) high = Math.min(high, s);
    });
  }
  return [low, high];
}

function replace(bands: Bands, band: Band, range: SpectrumRange): Bands {
  return { ...bands, [band.kind]: bands[band.kind].map((r, i) => (i === band.index ? range : r)) };
}

/** Shifts `band` by `delta` spectra, keeping its length, as far as its neighbours and the recording allow. */
export function moveBand(bands: Bands, band: Band, delta: number, n: number): Bands {
  const [start, end] = bands[band.kind][band.index];
  const [low, high] = room(bands, band, n);
  const shift = Math.min(Math.max(Math.round(delta), low - start), high - end);
  return replace(bands, band, [start + shift, end + shift]);
}

/** Moves one edge of `band` to `to`, keeping at least one spectrum and stopping at its neighbours. */
export function resizeBand(bands: Bands, band: Band, edge: "start" | "end", to: number, n: number): Bands {
  const [start, end] = bands[band.kind][band.index];
  const [low, high] = room(bands, band, n);
  const at = Math.round(to);
  return replace(bands, band, edge === "start" ? [Math.min(Math.max(at, low), end - 1), end] : [start, Math.max(Math.min(at, high), start + 1)]);
}

/**
 * Adds a range of `length` spectra (shorter if the gap is) in the middle of the largest free gap;
 * `null` when the recording is covered.
 */
export function addBand(bands: Bands, kind: BandKind, n: number, length: number): { bands: Bands; band: Band } | null {
  const taken = [...bands.on, ...bands.ref].sort((a, b) => a[0] - b[0]);
  let best: SpectrumRange = [0, 0];
  let from = 0;
  for (const [s, e] of [...taken, [n, n] as SpectrumRange]) {
    if (s - from > best[1] - best[0]) best = [from, s];
    from = Math.max(from, e);
  }
  const gap = best[1] - best[0];
  if (gap <= 0) return null;
  const size = Math.max(1, Math.min(Math.round(length), gap));
  const start = best[0] + Math.floor((gap - size) / 2);
  const list = [...bands[kind], [start, start + size] as SpectrumRange];
  return { bands: { ...bands, [kind]: list }, band: { kind, index: list.length - 1 } };
}

export function removeBand(bands: Bands, band: Band): Bands {
  return { ...bands, [band.kind]: bands[band.kind].filter((_, i) => i !== band.index) };
}

/** The parts of `ranges` outside every range in `taken`, in order. */
export function outsideOf(ranges: SpectrumRange[], taken: SpectrumRange[]): SpectrumRange[] {
  return taken.reduce<SpectrumRange[]>(
    (pieces, [s, e]) =>
      pieces.flatMap(([a, b]) =>
        ([[a, Math.min(b, s)], [Math.max(a, e), b]] as SpectrumRange[]).filter(([from, to]) => to > from),
      ),
    ranges,
  );
}
