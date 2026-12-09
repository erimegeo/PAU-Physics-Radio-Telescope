/**
 * Suggested reference direction of the live panel: in tracking mode with an installed HI pack, where the
 * visible sky near the target's elevation is weakest in HI (`reference_suggest`, computed in Rust).
 * Refreshed when the target, its (rounded) elevation, the site, dish or pack change, after a short pause
 * so typing does not start a search per keystroke, and once a minute; not on every render.
 */

import { useEffect, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { insideTauri } from "../lib/api";
import { parseNumber } from "../lib/format";
import type { InstalledPack } from "../packs/api";
import { recommendPack } from "../packs/suitability";
import { referenceSuggest, type ReferenceSuggestRequest, type ReferenceSuggestion } from "../processing/api";
import { chosenPack, type LiveForm } from "./liveForm";
import type { PointingState } from "./usePointing";

export type ReferenceState =
  /** Not tracking, or already flagged as a reference recording. */
  | { kind: "off" }
  | { kind: "noPack" }
  | { kind: "loading" }
  /** Why there is no suggestion (outside the app, unresolved target, invalid settings). */
  | { kind: "message"; text: string }
  /** No direction is visible at a similar elevation for the next 15 minutes. */
  | { kind: "none" }
  | { kind: "ready"; suggestion: ReferenceSuggestion; pack: string }
  | { kind: "error"; message: string };

export const REFRESH_MS = 60_000;
/** Pause after the last change before a search starts. */
export const DEBOUNCE_MS = 300;
/** Limits of the dish diameter (as the settings') and of the rest frequency (as the receiver's band) [Hz]. */
const DISH_M = [0.3, 100] as const;
const REST_HZ = [24e6, 2.2e9] as const;

/** The pack the suggestion comes from: the one chosen as the sky, else the installed pack recommended for the dish. */
export function suggestionPack(form: LiveForm, packs: InstalledPack[], dishDiameterM: number): InstalledPack | undefined {
  return chosenPack(form, packs) ?? recommendPack(packs, dishDiameterM)?.pack;
}

/** Whether the panel suggests a reference at all: tracking, and not already flagged as one. */
export function wantsSuggestion(form: LiveForm): boolean {
  return form.mode === "tracking" && form.reference === "off";
}

/** The request for the form's target at `unixS` with the saved dish, or what is wrong with the settings. */
export function suggestRequest(
  form: LiveForm,
  dishDiameterM: number,
  pack: InstalledPack,
  targetElevationDeg: number,
  unixS: number,
): { request: ReferenceSuggestRequest } | { error: string } {
  const [latitudeDeg, longitudeDeg, heightM, restMhz] = [form.latitude, form.longitude, form.height, form.restFrequency].map(parseNumber);
  if ([latitudeDeg, longitudeDeg, heightM, restMhz].some((v) => v === null)) {
    return { error: "Enter the site and rest frequency as numbers to get a suggestion." };
  }
  if (dishDiameterM < DISH_M[0] || dishDiameterM > DISH_M[1]) {
    return { error: "Dish diameter must be between 0.3 and 100 meters to get a suggestion." };
  }
  const restHz = restMhz! * 1e6;
  if (restHz < REST_HZ[0] || restHz > REST_HZ[1]) return { error: "Rest frequency must be 24 MHz to 2.2 GHz to get a suggestion." };
  return {
    request: {
      pack: pack.name,
      site: { latitudeDeg: latitudeDeg!, longitudeDeg: longitudeDeg!, heightM: heightM! },
      unixS,
      targetElevationDeg,
      dishDiameterM,
      restHz,
    },
  };
}

/**
 * What a suggestion depends on. The rounded elevation re-centres the band as the target moves, and a new
 * target's elevation arrives after the target itself, so it is part of the key; a change of key drops the
 * suggestion and the reply still in flight.
 */
export function suggestionKey(
  form: LiveForm | null,
  dishDiameterM: number | null,
  pack: InstalledPack | undefined,
  elevationDeg: number | null,
  error: string | null,
): string {
  return JSON.stringify([
    form !== null && wantsSuggestion(form),
    dishDiameterM,
    pack?.sha256,
    elevationDeg === null ? null : Math.round(elevationDeg),
    error,
    form && [form.targetFrame, form.targetLon, form.targetLat, form.latitude, form.longitude, form.height, form.restFrequency],
  ]);
}

/** `dishDiameterM` is the saved dish's; `null` until the settings are read. */
export function useReferenceSuggestion(
  form: LiveForm | null,
  dishDiameterM: number | null,
  packs: InstalledPack[],
  pointing: PointingState,
): ReferenceState {
  const [state, setState] = useState<ReferenceState>({ kind: "off" });
  const pack = form && dishDiameterM !== null ? suggestionPack(form, packs, dishDiameterM) : undefined;
  const wanted = form !== null && wantsSuggestion(form);
  const elevation = pointing.target?.current.elDeg ?? null;
  // The elevation changes every second; the search reads it when it starts.
  const latest = useRef({ form, dishDiameterM, pack, elevation });
  latest.current = { form, dishDiameterM, pack, elevation };
  const key = suggestionKey(form, dishDiameterM, pack, elevation, pointing.error);

  useEffect(() => {
    if (!wanted) return setState({ kind: "off" });
    // The pack is chosen by the dish, which is not read yet.
    if (dishDiameterM === null) return setState({ kind: "loading" });
    if (!pack) return setState({ kind: "noPack" });
    if (!insideTauri()) return setState({ kind: "message", text: "Suggested reference directions need the desktop app." });
    if (elevation === null) {
      return setState(pointing.error ? { kind: "message", text: pointing.error } : { kind: "loading" });
    }
    // A suggestion of the previous key is gone until the new reply arrives.
    setState({ kind: "loading" });
    let cancelled = false;
    const fetchNow = async () => {
      const { form: f, dishDiameterM: d, pack: p, elevation: el } = latest.current;
      if (cancelled || !f || d === null || !p || el === null || document.hidden) return;
      const built = suggestRequest(f, d, p, el, Date.now() / 1000);
      if ("error" in built) return setState({ kind: "message", text: built.error });
      try {
        const suggestion = await referenceSuggest(built.request);
        // A reply for an earlier key is dropped (the effect of that key was cleaned up).
        if (!cancelled) setState(suggestion ? { kind: "ready", suggestion, pack: p.name } : { kind: "none" });
      } catch (error) {
        if (!cancelled) setState({ kind: "error", message: describeError(error) });
      }
    };
    const first = setTimeout(() => void fetchNow(), DEBOUNCE_MS);
    const timer = setInterval(() => void fetchNow(), REFRESH_MS);
    // A search skipped while the window was hidden runs when it shows again.
    const visibility = () => {
      if (!document.hidden) void fetchNow();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [key]); // `key` stands for the values read through `latest`.

  return state;
}
