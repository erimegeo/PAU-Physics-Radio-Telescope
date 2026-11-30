import type { DishInput, DishOutput } from "../../lib/api";
import { formatNumber } from "../../lib/format";

type Props = { input: DishInput; output: DishOutput };

const WIDTH = 720;
const MARGIN_X = 84;
const MARGIN_TOP = 34;
const MARGIN_BOTTOM = 46;
const SAMPLES = 48;

/**
 * Cross-section of the paraboloid z = r² / (4f), drawn with equal scale on both axes.
 * The rib (r₀ to the rim) is drawn heavy, the hub region (r < r₀) thin.
 */
export function RibProfile({ input, output }: Props) {
  const radius = input.diameterM / 2;
  const focal = output.focalLengthM;
  const depth = output.depthMm / 1000;
  const hub = input.hubRadiusM;

  const scale = (WIDTH - 2 * MARGIN_X) / (2 * radius);
  const top = Math.max(focal, depth);
  const height = MARGIN_TOP + top * scale + MARGIN_BOTTOM;
  const cx = WIDTH / 2;
  const baseY = MARGIN_TOP + top * scale; // vertex (z = 0)

  const x = (r: number) => cx + r * scale;
  const y = (z: number) => baseY - z * scale;
  const z = (r: number) => (r * r) / (4 * focal);

  const curve = (from: number, to: number) => {
    const points: string[] = [];
    for (let i = 0; i <= SAMPLES; i += 1) {
      const r = from + ((to - from) * i) / SAMPLES;
      points.push(`${x(r).toFixed(2)},${y(z(r)).toFixed(2)}`);
    }
    return `M${points.join(" L")}`;
  };

  const label = (value: number, digits: number, unit: string) =>
    `${formatNumber(value, digits)}${unit === "°" ? "" : " "}${unit}`;

  return (
    <figure className="profile">
      <svg
        viewBox={`0 0 ${WIDTH} ${height.toFixed(1)}`}
        role="img"
        aria-label={`Dish cross-section: diameter ${label(input.diameterM, 2, "m")}, focal length ${label(focal * 1000, 0, "mm")}, depth ${label(output.depthMm, 1, "mm")}.`}
      >
        {/* axis */}
        <line className="axis" x1={cx} y1={MARGIN_TOP - 14} x2={cx} y2={baseY + 8} />

        {/* rays from the rim to the focus */}
        <line className="ray" x1={x(-radius)} y1={y(depth)} x2={cx} y2={y(focal)} />
        <line className="ray" x1={x(radius)} y1={y(depth)} x2={cx} y2={y(focal)} />

        {/* surface */}
        {hub > 0 && <path className="hub" d={curve(-hub, hub)} />}
        <path className="rib" d={curve(-radius, -hub)} />
        <path className="rib" d={curve(hub, radius)} />

        {/* focus */}
        <circle className="focus" cx={cx} cy={y(focal)} r={4.5} />
        <text className="lbl accent" x={cx + 10} y={y(focal) - 10}>
          focus, f = {label(focal * 1000, 0, "mm")}
        </text>

        {/* diameter dimension */}
        <line className="dim" x1={x(-radius)} y1={baseY + 22} x2={x(radius)} y2={baseY + 22} />
        <line className="dim" x1={x(-radius)} y1={baseY + 16} x2={x(-radius)} y2={baseY + 28} />
        <line className="dim" x1={x(radius)} y1={baseY + 16} x2={x(radius)} y2={baseY + 28} />
        <text className="lbl" x={cx} y={baseY + 39} textAnchor="middle">
          D = {label(input.diameterM * 1000, 0, "mm")}
        </text>

        {/* depth dimension */}
        <line className="dim" x1={x(radius) + 16} y1={y(depth)} x2={x(radius) + 16} y2={baseY} />
        <line className="dim" x1={x(radius) + 10} y1={y(depth)} x2={x(radius) + 22} y2={y(depth)} />
        <line className="dim" x1={x(radius) + 10} y1={baseY} x2={x(radius) + 22} y2={baseY} />
        <text className="lbl" x={x(radius) + 26} y={(y(depth) + baseY) / 2 + 4}>
          {label(output.depthMm, 0, "mm")}
        </text>

        {/* rim angle */}
        <text className="lbl muted" x={cx - 10} y={y(focal) - 10} textAnchor="end">
          ψ₀ = {label(output.edgeAngleDeg, 1, "°")}
        </text>
      </svg>
      <figcaption>
        Scaled cross-section. The thick line is the rib (from r₀ to the rim), the thin line the hub region. Dashed lines
        run from the focus to the rim; the feed has to illuminate this angle.
      </figcaption>
    </figure>
  );
}
