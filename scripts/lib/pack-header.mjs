// Reads the JSON header of a data pack (crates/rt-core/src/pack.rs): magic `RTPACK1\n`, u32 LE
// header length, UTF-8 JSON padded with spaces so the data starts at a multiple of 8.
// Checks the container and the fields the server and the app rely on; the full grid/size check
// is done by rt-core when a pack is installed.

const MAGIC = "RTPACK1\n";

export function parsePackHeader(bytes) {
  if (bytes.length < 12) throw new Error("The pack is truncated.");
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== MAGIC.charCodeAt(i)) throw new Error("Not a data pack (bad magic).");
  }
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  const end = 12 + length;
  if (end % 8 !== 0) throw new Error("The pack header is misaligned.");
  if (end > bytes.length) throw new Error("The pack is truncated.");
  let header;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(12, end)));
  } catch (error) {
    throw new Error(`The pack header is not valid JSON: ${error.message}`);
  }
  const { name, version, kind, source } = header ?? {};
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("The pack name is invalid.");
  if (!Number.isInteger(version) || version < 1) throw new Error("The pack version is invalid.");
  if (typeof kind !== "string" || !kind) throw new Error("The pack kind is missing.");
  if (typeof source?.license !== "string" || typeof source?.attribution !== "string") {
    throw new Error("The pack has no license or attribution.");
  }
  return header;
}
