import { describe, expect, it } from "vitest";
import { decodeSpectra, meanSpectrum, sha256Hex } from "./spectra";

function littleEndian(values: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length * 4);
  const view = new DataView(buffer);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return buffer;
}

describe("decodeSpectra", () => {
  it("decodes little-endian float32 rows", () => {
    // 1.0 = 00 00 80 3f, 2.0 = 00 00 00 40 (little-endian)
    const bytes = new Uint8Array([0x00, 0x00, 0x80, 0x3f, 0x00, 0x00, 0x00, 0x40]).buffer;
    expect(decodeSpectra(bytes, 2)).toEqual([new Float32Array([1, 2])]);

    const spectra = decodeSpectra(littleEndian([1, 2, 3, 4, 5, 6]), 3);
    expect(spectra).toHaveLength(2);
    expect(Array.from(spectra[0])).toEqual([1, 2, 3]);
    expect(Array.from(spectra[1])).toEqual([4, 5, 6]);
  });

  it("throws if the size is not a multiple of the channel count or the file is empty", () => {
    expect(() => decodeSpectra(littleEndian([1, 2, 3]), 2)).toThrow(/does not match/);
    expect(() => decodeSpectra(new ArrayBuffer(7), 1)).toThrow(/does not match/);
    expect(() => decodeSpectra(new ArrayBuffer(0), 4)).toThrow(/empty/);
    expect(() => decodeSpectra(littleEndian([1]), 0)).toThrow(/Invalid channel count/);
  });
});

describe("meanSpectrum", () => {
  it("averages channel by channel", () => {
    const mean = meanSpectrum([new Float32Array([1, 2, 3]), new Float32Array([3, 4, 5])]);
    expect(Array.from(mean)).toEqual([2, 3, 4]);
  });

  it("keeps precision with large numbers", () => {
    const row = new Float32Array([16777216, 1]);
    const mean = meanSpectrum(Array.from({ length: 1000 }, () => row));
    expect(Array.from(mean)).toEqual([16777216, 1]);
  });

  it("returns an empty array for an empty list", () => {
    expect(meanSpectrum([])).toHaveLength(0);
  });
});

describe("sha256Hex", () => {
  it("returns known digests", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc").buffer as ArrayBuffer)).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await sha256Hex(new ArrayBuffer(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
