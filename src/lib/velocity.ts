/** Radio-convention Doppler velocity: v = c (ν0 − ν) / ν0, positive when receding (lower frequency). */

/** Speed of light [km/s]. */
export const C_KMS = 299_792.458;

export function velocityKms(freqHz: number, restHz: number): number {
  return (C_KMS * (restHz - freqHz)) / restHz;
}

export function frequencyHz(vKms: number, restHz: number): number {
  return restHz * (1 - vKms / C_KMS);
}

/**
 * Velocity w.r.t. the local standard of rest [km/s] of a topocentric frequency, to first order in
 * v/c (0.01 km/s at 100 km/s). `correctionKms` is `lsrCorrectionKms` from `astro_pointing`, in
 * astropy's sense: v_LSR = v_topo + correction, positive when the observer moves toward the source.
 */
export function lsrVelocityKms(freqHz: number, restHz: number, correctionKms: number): number {
  return velocityKms(freqHz, restHz) + correctionKms;
}
