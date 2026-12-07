import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePackHeader } from "./pack-header.mjs";

const pack = new Uint8Array(readFileSync(new URL("../../crates/rt-core/tests/fixtures/hi4pi-test.rtpack", import.meta.url)));

describe("parsePackHeader", () => {
  it("reads the header of the test pack", () => {
    const header = parsePackHeader(pack);
    expect(header.name).toBe("hi4pi-sky-test");
    expect(header.version).toBe(1);
    expect(header.kind).toBe("hi-cube");
    expect(header.source.license).toMatch(/CC BY/);
  });

  it("rejects a bad magic value", () => {
    const bad = pack.slice();
    bad[0] = 0x58;
    expect(() => parsePackHeader(bad)).toThrow(/magic/);
  });

  it("rejects a truncated file and a header longer than the file", () => {
    expect(() => parsePackHeader(pack.subarray(0, 6))).toThrow(/truncated/);
    expect(() => parsePackHeader(pack.subarray(0, 40))).toThrow(/truncated/);
  });

  it("rejects a misaligned header length", () => {
    const bad = pack.slice();
    new DataView(bad.buffer).setUint32(8, 13, true);
    expect(() => parsePackHeader(bad)).toThrow(/misaligned/);
  });
});
