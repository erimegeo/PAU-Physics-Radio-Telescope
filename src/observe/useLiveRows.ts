/**
 * Waterfall rows of the live recording. New rows are pulled with `observeLiveRows` and appended to a
 * buffer that grows by doubling, which is the waterfall's redraw contract: a row never changes once
 * written and `count` rises with every append. One recording's rows are kept, at module level so a
 * page change does not refetch them: a new recording id starts an empty buffer, and the rows of a
 * stopped recording stay until then. Rust keeps serving the last recording's rows after it ends, so
 * a final pull brings the buffer to the saved spectrum count.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import { describeError } from "../auth/messages";
import { binFrequencyHz, type FrequencyAxis } from "../lib/plot";
import { observeLiveRows, type RowBatch } from "./api";
import type { LiveRecording } from "./recorder";

/** `count` rows of `bins` values; the arrays may be longer (spare capacity), entries past `count` are unused. */
export type LiveRows = {
  count: number;
  bins: number;
  values: Float32Array;
  bandPower: Float32Array;
  flagged: Uint16Array;
  burst: Uint8Array;
};

export const EMPTY_ROWS: LiveRows = {
  count: 0,
  bins: 0,
  values: new Float32Array(0),
  bandPower: new Float32Array(0),
  flagged: new Uint16Array(0),
  burst: new Uint8Array(0),
};

/**
 * Appends a batch, writing into spare capacity or into arrays twice as long. Rows already held (a
 * batch starting before `count`) are skipped; a batch starting after `count` would lose rows and throws.
 */
export function appendRows(rows: LiveRows, batch: RowBatch): LiveRows {
  if (batch.from > rows.count) throw new Error(`Waterfall rows ${rows.count} to ${batch.from - 1} are missing.`);
  if (rows.count > 0 && batch.bins !== rows.bins) throw new Error("The waterfall row width changed during the recording.");
  const skip = rows.count - batch.from;
  const added = batch.count - skip;
  if (added <= 0) return rows;

  const bins = batch.bins;
  const count = rows.count + added;
  let { values, bandPower, flagged, burst } = rows;
  if (count > bandPower.length) {
    const capacity = Math.max(count, 2 * bandPower.length, 64);
    values = new Float32Array(capacity * bins);
    values.set(rows.values.subarray(0, rows.count * bins));
    bandPower = new Float32Array(capacity);
    bandPower.set(rows.bandPower.subarray(0, rows.count));
    flagged = new Uint16Array(capacity);
    flagged.set(rows.flagged.subarray(0, rows.count));
    burst = new Uint8Array(capacity);
    burst.set(rows.burst.subarray(0, rows.count));
  }
  values.set(batch.values.subarray(skip * bins, batch.count * bins), rows.count * bins);
  bandPower.set(batch.bandPower.subarray(skip, batch.count), rows.count);
  flagged.set(batch.flagged.subarray(skip, batch.count), rows.count);
  burst.set(batch.burst.subarray(skip, batch.count), rows.count);
  return { count, bins, values, bandPower, flagged, burst };
}

export type RowsState = { id: string | null; rows: LiveRows; error: string | null };

/** Rows of one recording at a time, fetched with `fetchRows(from)`; never more than one request in flight. */
export function createRowStore(fetchRows: (from: number) => Promise<RowBatch | null>) {
  let state: RowsState = { id: null, rows: EMPTY_ROWS, error: null };
  let busy: Promise<void> | null = null;
  let again = false;
  const listeners = new Set<() => void>();
  const set = (next: RowsState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  /** Fetches the rows after those held. A call during a request adds one more pass; the promise settles after it. */
  const pull = (): Promise<void> => {
    if (busy) {
      again = true;
      return busy;
    }
    busy = (async () => {
      try {
        do {
          again = false;
          const owner = state.id;
          if (owner === null) return;
          const batch = await fetchRows(state.rows.count);
          // A batch requested for a recording that has since been replaced is dropped.
          if (state.id === owner && batch && batch.count > 0) set({ ...state, rows: appendRows(state.rows, batch), error: null });
        } while (again);
      } catch (error) {
        set({ ...state, error: describeError(error) });
      } finally {
        busy = null;
      }
    })();
    return busy;
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Switches to a recording; another id starts with no rows, the same id keeps them. */
    select(id: string) {
      if (id !== state.id) set({ id, rows: EMPTY_ROWS, error: null });
    },
    pull,
  };
}

const shared = createRowStore(observeLiveRows);

/** Rows the buffer should reach: those of the latest update, or the saved spectra once the recording has ended. */
export function rowTarget(recording: LiveRecording | null): number {
  return Math.max(recording?.latest?.rows ?? 0, recording?.savedSpectra ?? 0);
}

/** Rows of the recording `recordingId` (the running one or the last one), pulled until there are `rows`. */
export function useLiveRows(recordingId: string | null, rows: number) {
  const state = useSyncExternalStore(shared.subscribe, shared.get);
  useEffect(() => {
    if (recordingId !== null) shared.select(recordingId);
  }, [recordingId]);
  useEffect(() => {
    if (recordingId !== null && rows > shared.get().rows.count) void shared.pull();
  }, [recordingId, rows]);
  // Until the new id is selected, the previous recording's rows must not show.
  const current = state.id === recordingId;
  return { rows: current ? state.rows : EMPTY_ROWS, error: current ? state.error : null };
}

/** Inclusive range of the bins whose centers lie in `window` (all bins for `null`); the nearest bin if none does. */
export function binRange(axis: FrequencyAxis, bins: number, window: [number, number] | null): [number, number] {
  if (bins <= 0) return [0, -1];
  if (!window) return [0, bins - 1];
  const first = binFrequencyHz(axis, bins, 0);
  const width = bins > 1 ? binFrequencyHz(axis, bins, 1) - first : axis.sampleRateHz;
  const clamp = (k: number) => Math.min(bins - 1, Math.max(0, k));
  const low = Math.ceil((window[0] - first) / width - 1e-9);
  const high = Math.floor((window[1] - first) / width + 1e-9);
  if (low <= high) return [clamp(low), clamp(high)];
  const nearest = clamp(Math.round(((window[0] + window[1]) / 2 - first) / width));
  return [nearest, nearest];
}

export type RangePower = { values: Float32Array; count: number; range: [number, number]; source: Float32Array };

/**
 * Mean of the bins in `range` for every row: the power of the visible part of the band. Continues
 * `previous` when only rows were appended to the same buffer, so each update costs only its new rows.
 */
export function rangePower(rows: LiveRows, range: [number, number], previous: RangePower | null): RangePower {
  const [k0, k1] = range;
  const reuse =
    previous !== null &&
    previous.source === rows.values &&
    previous.range[0] === k0 &&
    previous.range[1] === k1 &&
    previous.count <= rows.count;
  const values = reuse ? previous.values : new Float32Array(rows.bandPower.length);
  for (let r = reuse ? previous.count : 0; r < rows.count; r += 1) {
    const base = r * rows.bins;
    let sum = 0;
    for (let k = k0; k <= k1; k += 1) sum += rows.values[base + k];
    values[r] = sum / (k1 - k0 + 1);
  }
  return { values, count: rows.count, range, source: rows.values };
}

/** `rangePower` kept across renders; nothing is computed (and the cache is kept) while `range` is `null`. */
export function useRangePower(rows: LiveRows, range: [number, number] | null): Float32Array | null {
  const cache = useRef<RangePower | null>(null);
  if (range === null) return null;
  // Idempotent for equal inputs, so a repeated render only re-checks the cache.
  cache.current = rangePower(rows, range, cache.current);
  return cache.current.values;
}

/** Start time of each burst (the first row of each run of burst rows), as row index × integration time. */
export function burstStarts(rows: LiveRows, integrationS: number): number[] {
  const times: number[] = [];
  for (let r = 0; r < rows.count; r += 1) {
    if (rows.burst[r] && (r === 0 || !rows.burst[r - 1])) times.push(r * integrationS);
  }
  return times;
}
