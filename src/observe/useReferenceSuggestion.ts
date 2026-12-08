/**
 * Suggested reference direction of the live panel: in tracking mode with an installed HI pack, where the
 * visible sky near the target's elevation is weakest in HI (`reference_suggest`, computed in Rust).
 * Refreshed when the target, site, dish or pack change and once a minute, not on every render.
 */

import { useEffect, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { insideTauri } from "../lib/api";
import { parseNumber } from "../lib/format";
import type { InstalledPack } from "../packs/api";
import { referenceSuggest, type ReferenceSuggestRequest, type ReferenceSuggestion } from "../processing/api";
import { chosenPack, type LiveForm } from "./liveForm";
import type { PointingState } from "./usePointing";

export type ReferenceState =
  /** Not tracking, or already flagged as a reference recording. */
  | { kind: "off" }
  | { kind: "noPack" }
  | { kind: "loading" }
  /** No direction is visible at a similar elevation for the next 15 minutes. */
  | { kind: "none" }
  | { kind: "ready"; suggestion: ReferenceSuggestion; pack: string }
  | { kind: "error"; message: string };

export const REFRESH_MS = 60_000;

/** The pack the suggestion comes from: the one chosen as the sky, else the first installed HI cube. */
export function suggestionPack(form: LiveForm, packs: InstalledPack[]): InstalledPack | undefined {
  return chosenPack(form, packs) ?? packs.find((pack) => pack.kind === "hi-cube");
}

/** Whether the panel suggests a reference at all: tracking, and not already flagged as one. */
export function wantsSuggestion(form: LiveForm): boolean {
  return form.mode === "tracking" && form.reference !== "on";
}

/** The request for the form's target at `unixS`, or `null` while a number is missing. */
export function suggestRequest(
  form: LiveForm,
  pack: InstalledPack,
  targetElevationDeg: number,
  unixS: number,
): ReferenceSuggestRequest | null {
  const [latitudeDeg, longitudeDeg, heightM, dishDiameterM, restMhz] = [
    form.latitude,
    form.longitude,
    form.height,
    form.dishDiameter,
    form.restFrequency,
  ].map(parseNumber);
  if ([latitudeDeg, longitudeDeg, heightM, dishDiameterM, restMhz].some((v) => v === null)) return null;
  return {
    pack: pack.name,
    site: { latitudeDeg: latitudeDeg!, longitudeDeg: longitudeDeg!, heightM: heightM! },
    unixS,
    targetElevationDeg,
    dishDiameterM: dishDiameterM!,
    restHz: restMhz! * 1e6,
  };
}

export function useReferenceSuggestion(form: LiveForm | null, packs: InstalledPack[], pointing: PointingState): ReferenceState {
  const [state, setState] = useState<ReferenceState>({ kind: "off" });
  const pack = form ? suggestionPack(form, packs) : undefined;
  const wanted = form !== null && wantsSuggestion(form);
  const elevation = pointing.target?.current.elDeg ?? null;
  // The elevation changes every second; the effect reads it when it fetches.
  const latest = useRef({ form, pack, elevation });
  latest.current = { form, pack, elevation };
  // What a new suggestion depends on; the target's elevation only as to whether it is known.
  const key = JSON.stringify([
    wanted,
    pack?.sha256,
    elevation !== null,
    form && [form.targetFrame, form.targetLon, form.targetLat, form.latitude, form.longitude, form.height, form.dishDiameter, form.restFrequency],
  ]);

  useEffect(() => {
    if (!wanted) return setState({ kind: "off" });
    if (!pack) return setState({ kind: "noPack" });
    if (!insideTauri() || elevation === null) return setState({ kind: "loading" });
    let cancelled = false;
    const fetchNow = async () => {
      const { form: f, pack: p, elevation: el } = latest.current;
      if (!f || !p || el === null || document.hidden) return;
      const request = suggestRequest(f, p, el, Date.now() / 1000);
      if (!request) return setState({ kind: "off" });
      try {
        const suggestion = await referenceSuggest(request);
        if (!cancelled) setState(suggestion ? { kind: "ready", suggestion, pack: p.name } : { kind: "none" });
      } catch (error) {
        if (!cancelled) setState({ kind: "error", message: describeError(error) });
      }
    };
    void fetchNow();
    const timer = setInterval(() => void fetchNow(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key]); // `key` stands for the values read through `latest`.

  return state;
}
