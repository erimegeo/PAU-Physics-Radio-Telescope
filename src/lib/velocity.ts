/** Radio-convention Doppler velocity: v = c (ν0 − ν) / ν0, positive when receding (lower frequency). */

/** Speed of light [km/s]. */
export const C_KMS = 299_792.458;

export function velocityKms(freqHz: number, restHz: number): number {
  return (C_KMS * (restHz - freqHz)) / restHz;
}

export function frequencyHz(vKms: number, restHz: number): number {
  return restHz * (1 - vKms / C_KMS);
}
