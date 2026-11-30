import { linePath, paddedRange } from "../lib/plot";

const WIDTH = 132;
const HEIGHT = 30;

/** Miniature spectrum for a list row. Decorative; the row text carries the same information. */
export function Sparkline({ values }: { values: number[] }) {
  const [low, high] = paddedRange([values]);
  const path =
    values.length < 2
      ? ""
      : linePath(
          values,
          (index) => (index / (values.length - 1)) * WIDTH,
          (value) => HEIGHT - ((value - low) / (high - low)) * HEIGHT,
        );
  return (
    <svg className="spark" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
