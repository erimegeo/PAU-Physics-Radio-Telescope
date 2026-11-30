/** Semantic version comparison (core numbers and prerelease tags; build metadata is ignored). */

type Parsed = { core: number[]; pre: string[] | null };

function parse(version: string): Parsed {
  const text = version.trim().replace(/^v/i, "").split("+")[0];
  const dash = text.indexOf("-");
  const corePart = dash === -1 ? text : text.slice(0, dash);
  const prePart = dash === -1 ? null : text.slice(dash + 1);
  const core = [0, 1, 2].map((i) => {
    const n = Number.parseInt(corePart.split(".")[i] ?? "0", 10);
    return Number.isFinite(n) ? n : 0;
  });
  return { core, pre: prePart ? prePart.split(".") : null };
}

function comparePre(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return Math.sign(d);
    } else if (xn !== yn) {
      return xn ? -1 : 1; // numeric identifiers rank below alphanumeric ones
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** Negative when `a < b`, zero when equal, positive when `a > b`. A prerelease ranks below its release. */
export function compareVersions(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i] - pb.core[i];
    if (d !== 0) return Math.sign(d);
  }
  if (pa.pre === null && pb.pre === null) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return comparePre(pa.pre, pb.pre);
}
