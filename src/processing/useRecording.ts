/** The spectra and recorded interference mask of a local observation, for the processing waterfalls. */

import { useEffect, useState } from "react";
import { describeError } from "../auth/messages";
import { observeReadFlags, observeReadSpectra } from "../observe/api";

export type RecordingRows = { id: string; rows: Float32Array; count: number; flagged: Uint16Array | undefined };

/**
 * Flagged channels of each spectrum from the mask file (`ceil(channels / 8)` bytes per spectrum, LSB
 * first); `undefined` for a recording without a mask.
 */
export function flaggedCounts(mask: ArrayBuffer, channels: number, count: number): Uint16Array | undefined {
  const stride = Math.ceil(channels / 8);
  if (mask.byteLength !== stride * count || count === 0) return undefined;
  const bytes = new Uint8Array(mask);
  const counts = new Uint16Array(count);
  for (let i = 0; i < count; i += 1) {
    let n = 0;
    for (let k = 0; k < channels; k += 1) n += (bytes[i * stride + (k >> 3)] >> (k & 7)) & 1;
    counts[i] = n;
  }
  return counts;
}

/** Reads the recording `id` of `channels` channels; `null` while loading or without an id. */
export function useRecording(id: string | null, channels: number): { data: RecordingRows | null; error: string | null } {
  const [state, setState] = useState<{ data: RecordingRows | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    setState({ data: null, error: null });
    if (!id) return;
    let current = true;
    Promise.all([observeReadSpectra(id), observeReadFlags(id)])
      .then(([spectra, mask]) => {
        // Little-endian float32, as the live rows: every supported platform is little-endian.
        const rows = new Float32Array(spectra);
        const count = Math.floor(rows.length / channels);
        if (current) setState({ data: { id, rows, count, flagged: flaggedCounts(mask, channels, count) }, error: null });
      })
      .catch((error: unknown) => current && setState({ data: null, error: `The spectra could not be read: ${describeError(error)}` }));
    return () => {
      current = false;
    };
  }, [id, channels]);
  return state;
}
