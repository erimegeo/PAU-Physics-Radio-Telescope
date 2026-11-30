/** Decoding the spectrum file: little-endian 32-bit float, spectrum × channel, row by row. */

export function decodeSpectra(bytes: ArrayBuffer, channels: number): Float32Array[] {
  if (!Number.isInteger(channels) || channels <= 0) throw new Error("Invalid channel count.");
  if (bytes.byteLength === 0) throw new Error("Spectrum file is empty.");
  const rowBytes = channels * 4;
  if (bytes.byteLength % rowBytes !== 0) {
    throw new Error(`File size (${bytes.byteLength} bytes) does not match the channel count (${channels}).`);
  }

  const view = new DataView(bytes);
  const spectra: Float32Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += rowBytes) {
    const row = new Float32Array(channels);
    for (let k = 0; k < channels; k += 1) row[k] = view.getFloat32(offset + k * 4, true);
    spectra.push(row);
  }
  return spectra;
}

/** Channel-by-channel mean of the spectra. The sum is kept in double precision. */
export function meanSpectrum(spectra: Float32Array[]): Float32Array {
  if (spectra.length === 0) return new Float32Array(0);
  const sum = new Float64Array(spectra[0].length);
  for (const row of spectra) {
    for (let k = 0; k < sum.length; k += 1) sum[k] += row[k];
  }
  const mean = new Float32Array(sum.length);
  for (let k = 0; k < sum.length; k += 1) mean[k] = sum[k] / spectra.length;
  return mean;
}

/** SHA-256 digest, lowercase hexadecimal. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
