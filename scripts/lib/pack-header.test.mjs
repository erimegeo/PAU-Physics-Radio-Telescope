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

  function rebuild(edit) {
    const length = new DataView(pack.buffer, pack.byteOffset).getUint32(8, true);
    const json = new TextEncoder().encode(edit(new TextDecoder().decode(pack.subarray(12, 12 + length))));
    const out = new Uint8Array(12 + length);
    out.set(pack.subarray(0, 12));
    out.fill(0x20, 12);
    out.set(json.subarray(0, length), 12);
    return { out };
  }

  it("rejects invalid JSON", () => {
    const bad = pack.slice();
    bad[12] = 0x7b;
    bad[13] = 0x7b;
    expect(() => parsePackHeader(bad)).toThrow(/valid JSON/);
  });

  it("rejects a bad name", () => {
    const { out } = rebuild((t) => t.replace('"name":"hi4pi-sky-test"', '"name":"Bad/Name"'));
    expect(() => parsePackHeader(out)).toThrow(/name/);
  });

  it("rejects a missing license", () => {
    const { out } = rebuild((t) => t.replace('"license"', '"licence"'));
    expect(() => parsePackHeader(out)).toThrow(/license/);
  });
});
