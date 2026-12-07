/** Side-effect-free plot geometry: axis ticks, value range, line path, frequency axis. */

const EPSILON = 1e-9;

/** Approximately `target` ticks between `min` and `max`, at multiples of 1, 2 or 5 × 10ⁿ. */
export function niceTicks(min: number, max: number, target: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(target > 0)) return [];
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  if (low === high) return [low];

  const raw = (high - low) / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice = fraction <= 1 + EPSILON ? 1 : fraction <= 2 + EPSILON ? 2 : fraction <= 5 + EPSILON ? 5 : 10;
  const step = nice * power;
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + EPSILON));

  const ticks: number[] = [];
  const first = Math.ceil(low / step - EPSILON);
  const last = Math.floor(high / step + EPSILON);
  // toFixed removes floating-point residue (such as 0.30000000000000004) and negative zero.
  for (let k = first; k <= last; k += 1) ticks.push(Number((k * step).toFixed(decimals)));
  return ticks;
}

/** Decimal places needed to resolve the tick step. */
export function tickDecimals(ticks: number[]): number {
  if (ticks.length < 2) return 0;
  const step = Math.abs(ticks[1] - ticks[0]);
  return Math.max(0, -Math.floor(Math.log10(step) + EPSILON));
}

/** Value range of all series with a margin at both ends; non-finite values are ignored. */
export function paddedRange(series: ArrayLike<number>[]): [number, number] {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const values of series) {
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      if (!Number.isFinite(value)) continue;
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  if (low > high) return [0, 1];
  if (low === high) {
    const pad = Math.abs(low) * 0.05 || 1;
    return [low - pad, high + pad];
  }
  const pad = (high - low) * 0.06;
  return [low - pad, high + pad];
}

function coordinate(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** SVG path of a series; the line is interrupted at non-finite values. */
export function linePath(values: ArrayLike<number>, x: (index: number) => number, y: (value: number) => number): string {
  let path = "";
  let penDown = false;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (!Number.isFinite(value)) {
      penDown = false;
      continue;
    }
    path += `${penDown ? "L" : "M"}${coordinate(x(i))},${coordinate(y(value))}`;
    penDown = true;
  }
  return path;
}

export type FrequencyAxis = { centerFrequencyHz: number; sampleRateHz: number; channels: number };

/**
 * Frequency of point `index` out of `points` [Hz]. At full resolution this is the channel
 * frequency; for a block average (such as the preview) it is the centre frequency of the block.
 */
export function binFrequencyHz(axis: FrequencyAxis, points: number, index: number): number {
  const width = axis.sampleRateHz / axis.channels;
  const middle = Math.floor(axis.channels / 2);
  if (points >= axis.channels) return axis.centerFrequencyHz + (index - middle) * width;
  const block = Math.ceil(axis.channels / points);
  const centerChannel = index * block + (block - 1) / 2;
  return axis.centerFrequencyHz + (centerChannel - middle) * width;
}

/** Values of the points whose frequency lies in [lowHz, highHz]: the value range of a zoomed plot. */
export function valuesInBand(values: ArrayLike<number>, axis: FrequencyAxis, lowHz: number, highHz: number): number[] {
  const inside: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const hz = binFrequencyHz(axis, values.length, i);
    if (hz >= lowHz && hz <= highHz) inside.push(values[i]);
  }
  return inside;
}

/**
 * Frequency window `width` wide around `centerHz`, at least `minWidth` and at most the full band
 * wide, shifted to lie inside the full band [low, high].
 */
export function clampWindow(centerHz: number, width: number, full: [number, number], minWidth: number): [number, number] {
  const span = Math.min(full[1] - full[0], Math.max(minWidth, width));
  const low = Math.min(Math.max(centerHz - span / 2, full[0]), full[1] - span);
  return [low, low + span];
}

/**
 * Window scaled by `factor` (below 1 zooms in) about `anchorHz`, which keeps its place on the
 * axis; at least `minWidth` wide and inside the full band. `null` once it would cover the full band.
 */
export function zoomAbout(
  window: [number, number],
  anchorHz: number,
  factor: number,
  full: [number, number],
  minWidth: number,
): [number, number] | null {
  const width = Math.max(minWidth, (window[1] - window[0]) * factor);
  if (width >= full[1] - full[0]) return null;
  const fraction = (anchorHz - window[0]) / (window[1] - window[0]);
  const low = Math.min(Math.max(anchorHz - fraction * width, full[0]), full[1] - width);
  return [low, low + width];
}

/**
 * Reduces `values` to at most `columns` groups of consecutive points, keeping each group's minimum
 * and maximum (NaN when it has no finite value), so a single high point is never lost. With fewer
 * points than columns every point is its own group.
 */
export function decimateMinMax(values: ArrayLike<number>, columns: number) {
  const n = values.length;
  const count = Math.max(0, Math.min(n, Math.floor(columns)));
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const first = new Int32Array(count);
  const last = new Int32Array(count);
  for (let k = 0; k < count; k += 1) {
    const from = Math.floor((k * n) / count);
    const to = Math.floor(((k + 1) * n) / count) - 1;
    let low = Number.NaN;
    let high = Number.NaN;
    for (let i = from; i <= to; i += 1) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (!(v >= low)) low = v;
      if (!(v <= high)) high = v;
    }
    min[k] = low;
    max[k] = high;
    first[k] = from;
    last[k] = to;
  }
  return { min, max, first, last };
}
