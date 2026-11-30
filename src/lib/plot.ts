/** Pure parts of plot drawing: axis ticks, value range, line path, frequency axis. */

const EPSILON = 1e-9;

/** About `target` ticks between `min` and `max`, placed on 1, 2 or 5 times a power of ten. */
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

/** Number of decimal places required by the step between ticks. */
export function tickDecimals(ticks: number[]): number {
  if (ticks.length < 2) return 0;
  const step = Math.abs(ticks[1] - ticks[0]);
  return Math.max(0, -Math.floor(Math.log10(step) + EPSILON));
}

/** Value range that covers all series with a margin at both ends. Non-finite values are ignored. */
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

/** Converts values to an SVG path. The line is broken at non-finite values. */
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
 * Frequency of point `index` in an array of `points` points, Hz.
 * At full resolution this is the channel frequency; for a block average such as the preview it is the block's centre frequency.
 */
export function binFrequencyHz(axis: FrequencyAxis, points: number, index: number): number {
  const width = axis.sampleRateHz / axis.channels;
  const middle = Math.floor(axis.channels / 2);
  if (points >= axis.channels) return axis.centerFrequencyHz + (index - middle) * width;
  const block = Math.ceil(axis.channels / points);
  const centerChannel = index * block + (block - 1) / 2;
  return axis.centerFrequencyHz + (centerChannel - middle) * width;
}
