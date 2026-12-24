import { memo, useMemo } from "react";
import { condense } from "../lib/overview";

const WIDTH = 200;
const HEIGHT = 44;

/** The shape of the last day, without axes: the figure beside it carries the value. `max` fixes the scale, as for percentages. */
export const Sparkline = memo(function Sparkline({ values, color, max, className }: { values: readonly (number | null)[]; color: string; max?: number; className?: string }) {
  const line = useMemo(() => {
    const points = condense(values);
    const known = points.filter((value): value is number => value !== null);
    if (known.length < 2) return null;
    const top = max ?? Math.max(...known) * 1.15;
    const x = (index: number) => (index / (points.length - 1)) * WIDTH;
    const y = (value: number) => HEIGHT - 2 - (top > 0 ? Math.min(1, value / top) : 0) * (HEIGHT - 4);
    let path = "";
    let pen = false;
    points.forEach((value, index) => {
      if (value === null) { pen = false; return; }
      path += `${pen ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
      pen = true;
    });
    return { path, whole: known.length === points.length };
  }, [values, max]);
  if (!line) return <span className={className} />;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className={className} aria-hidden="true">
      {line.whole && <path d={`${line.path}L${WIDTH} ${HEIGHT}L0 ${HEIGHT}z`} fill={color} opacity={0.14} />}
      <path d={line.path} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
});
