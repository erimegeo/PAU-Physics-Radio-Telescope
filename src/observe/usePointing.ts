/**
 * Pointing helper: once a second, `astro_pointing` (computed in Rust) for where the dish points and,
 * in fixed mode with a target entered, for the target itself (its transit). This module only builds
 * the requests and words the results.
 */

import { useEffect, useState } from "react";
import { describeError } from "../auth/messages";
import { insideTauri } from "../lib/api";
import { parseNumber } from "../lib/format";
import type { TargetCoordinate, TargetFrame } from "../lib/observation";
import { astroPointing, type PointingInfo, type PointingRequest } from "./api";
import type { LiveForm } from "./liveForm";

type Request = Omit<PointingRequest, "unixS">;

/** Requests for the dish direction and, in fixed mode with a target, for the target; or what is missing. */
export function pointingRequests(form: LiveForm): { dish: Request; target: Request | null } | { error: string } {
  const [latitudeDeg, longitudeDeg, heightM] = [form.latitude, form.longitude, form.height].map(parseNumber);
  if (latitudeDeg === null || longitudeDeg === null || heightM === null) {
    return { error: "Enter the site latitude, longitude and height in More settings." };
  }
  const site = { latitudeDeg, longitudeDeg, heightM };

  let target: TargetCoordinate | null = null;
  if (form.targetLon.trim() !== "" || form.targetLat.trim() !== "") {
    const [lonDeg, latDeg] = [form.targetLon, form.targetLat].map(parseNumber);
    if (lonDeg === null || latDeg === null) return { error: "Enter the target coordinates as numbers." };
    target = { frame: form.targetFrame as TargetFrame, lonDeg, latDeg };
  }

  if (form.mode === "tracking") {
    if (!target) return { error: "Enter the target coordinates to track it." };
    return { dish: { site, mode: "tracking", azimuthDeg: 0, elevationDeg: 0, target }, target: null };
  }
  const [azimuthDeg, elevationDeg] = [form.azimuth, form.elevation].map(parseNumber);
  if (azimuthDeg === null || elevationDeg === null) return { error: "Enter the azimuth and elevation as numbers." };
  return {
    dish: { site, mode: "fixed", azimuthDeg, elevationDeg, target: null },
    target: target && { site, mode: "tracking", azimuthDeg: 0, elevationDeg: 0, target },
  };
}

/** Notes on a target's visibility from a site at `latitudeDeg`; none of them is an error. */
export function pointingNotes(target: PointingInfo | null, latitudeDeg: number): string[] {
  if (!target) return [];
  const dec = target.current.decDeg;
  const notes: string[] = [];
  if (target.transit === null) notes.push("Never rises from this site.");
  else if (target.belowHorizon) notes.push("Below the horizon now.");
  if (latitudeDeg >= 0 ? dec > 90 - latitudeDeg : dec < -90 - latitudeDeg) notes.push("Circumpolar: never sets from this site.");
  if (Math.abs(dec) > 85) notes.push("Near the celestial pole: it stays at almost the same azimuth and elevation.");
  return notes;
}

/** Azimuth of the meridian where a target culminates: south (180°) below the zenith's declination, north (0°) above it. */
export function meridianAzimuthDeg(decDeg: number, latitudeDeg: number): 0 | 180 {
  return decDeg > latitudeDeg ? 0 : 180;
}

export type PointingState = {
  /** Where the dish points: the fixed azimuth and elevation, or the tracked target. */
  dish: PointingInfo | null;
  /** The target: the tracked one, or in fixed mode the one entered for its transit. */
  target: PointingInfo | null;
  error: string | null;
};

const NONE: PointingState = { dish: null, target: null, error: null };

/** `next`, or `current` when equal, so an unchanged result does not re-render. */
function unlessSame(next: PointingState) {
  return (current: PointingState) => (JSON.stringify(current) === JSON.stringify(next) ? current : next);
}

/** Pointing summaries for the form, refreshed every second while the window is visible. */
export function usePointing(form: LiveForm | null): PointingState {
  const [state, setState] = useState<PointingState>(NONE);
  const requests = form ? pointingRequests(form) : null;
  const key = JSON.stringify(requests);

  useEffect(() => {
    if (!requests || !insideTauri()) return setState(unlessSame(NONE));
    if ("error" in requests) return setState(unlessSame({ ...NONE, error: requests.error }));
    let cancelled = false;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const unixS = Date.now() / 1000;
        const [dish, target] = await Promise.all([
          astroPointing({ ...requests.dish, unixS }),
          requests.target ? astroPointing({ ...requests.target, unixS }) : null,
        ]);
        if (cancelled) return;
        const errors = [dish, target].flatMap((result) => (result && !result.ok ? result.errors.map((e) => e.message) : []));
        const dishInfo = dish.ok ? dish.value : null;
        setState(
          unlessSame({
            dish: dishInfo,
            target: target ? (target.ok ? target.value : null) : requests.dish.mode === "tracking" ? dishInfo : null,
            error: errors.length > 0 ? errors.join(" ") : null,
          }),
        );
      } catch (error) {
        if (!cancelled) setState(unlessSame({ ...NONE, error: describeError(error) }));
      } finally {
        busy = false;
      }
    };
    // The timer stops while the window is hidden and restarts, with an immediate tick, when it shows.
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = () => {
      if (timer !== undefined || document.hidden) return;
      void tick();
      timer = setInterval(() => void tick(), 1000);
    };
    const pause = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const visibility = () => (document.hidden ? pause() : run());
    run();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelled = true;
      pause();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [key]); // `key` stands for `requests`, which is rebuilt on every render.

  return state;
}
