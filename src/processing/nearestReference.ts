/**
 * Candidate reference recordings for an ON observation, for the processing screen's picker: those
 * flagged as references first, then by how close their start is to the ON recording's; recordings
 * whose band or integration differ cannot be divided by the ON one and are listed with the reason.
 */

import type { ObservationMeta } from "../lib/observation";

/** The part of `meta.json` the ordering reads. */
export type RecordingInfo = Pick<ObservationMeta, "id" | "startedAt" | "format" | "reference">;

export type Candidate<T extends RecordingInfo> = { meta: T; reference: boolean; offsetS: number | null };
export type Incompatible<T extends RecordingInfo> = { meta: T; reasons: string[] };

/** Why `other` cannot serve as a reference for `on`: every differing band setting, empty when it can. */
export function mismatches(on: RecordingInfo, other: RecordingInfo): string[] {
  const [a, b] = [on.format, other.format];
  const reasons: string[] = [];
  const mhz = (hz: number) => `${hz / 1e6} MHz`;
  if (a.centerFrequencyHz !== b.centerFrequencyHz) {
    reasons.push(`Center frequency ${mhz(b.centerFrequencyHz)}, not ${mhz(a.centerFrequencyHz)}.`);
  }
  if (a.channels !== b.channels) reasons.push(`${b.channels} channels, not ${a.channels}.`);
  if (a.sampleRateHz !== b.sampleRateHz) reasons.push(`Sample rate ${mhz(b.sampleRateHz)}, not ${mhz(a.sampleRateHz)}.`);
  if (a.integrationS !== b.integrationS) reasons.push(`Integration ${b.integrationS} s, not ${a.integrationS} s.`);
  return reasons;
}

/**
 * The recordings of `list` (the ON recording itself left out) that can serve as a reference for `on`,
 * ordered by reference flag, then by |start time difference|, then by ID; and the others with their reasons.
 * A start time that cannot be read sorts last.
 */
export function nearestReferences<T extends RecordingInfo>(
  on: RecordingInfo,
  list: T[],
): { candidates: Candidate<T>[]; incompatible: Incompatible<T>[] } {
  const onStart = Date.parse(on.startedAt);
  const candidates: Candidate<T>[] = [];
  const incompatible: Incompatible<T>[] = [];
  for (const meta of list) {
    if (meta.id === on.id) continue;
    const reasons = mismatches(on, meta);
    if (reasons.length > 0) {
      incompatible.push({ meta, reasons });
      continue;
    }
    const offset = Math.abs(Date.parse(meta.startedAt) - onStart) / 1000;
    candidates.push({ meta, reference: meta.reference === true, offsetS: Number.isFinite(offset) ? offset : null });
  }
  const rank = (c: Candidate<T>) => c.offsetS ?? Infinity;
  candidates.sort((x, y) => Number(y.reference) - Number(x.reference) || rank(x) - rank(y) || (x.meta.id < y.meta.id ? -1 : 1));
  return { candidates, incompatible };
}
