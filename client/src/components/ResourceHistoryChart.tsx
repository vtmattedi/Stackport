import { useId } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CHART_GRID_COLOR, CHART_TICK, CHART_TOOLTIP_STYLE, RESOURCE_CHART_MARGIN, formatChartTick } from "../lib/charts";
import { Hint } from "./ui/text";

export type ResourceSeries<T> = { key: Extract<keyof T, string>; label: string; color: string };

export function ResourceHistoryChart<T extends { ts: string }>({
  title, history, series, format, emptyText, height = 180, domain,
}: {
  title: string;
  history: T[];
  series: readonly ResourceSeries<T>[];
  format: (value: number) => string;
  emptyText: string;
  height?: number;
  domain?: [number, number];
}) {
  const heading = useId();
  const plot = series.map((item) => ({ ...item, points: history.filter((point) => typeof point[item.key] === "number").length }));
  const present = plot.filter((item) => item.points > 0);

  return (
    <section className="grid min-w-0 gap-2" aria-labelledby={heading}>
      <h3 id={heading} className="text-xs font-semibold text-[var(--dim)]">{title}</h3>
      {present.length === 0 ? <Hint>{emptyText}</Hint> : (
        <ResponsiveContainer width="100%" height={height} minWidth={0}>
          <LineChart data={history} margin={RESOURCE_CHART_MARGIN}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
            <XAxis dataKey="ts" tick={CHART_TICK} tickFormatter={formatChartTick} minTickGap={24} />
            <YAxis width="auto" tick={CHART_TICK} domain={domain} tickFormatter={format} />
            <Tooltip contentStyle={CHART_TOOLTIP_STYLE} labelFormatter={formatChartTick}
              formatter={(value) => typeof value === "number" ? format(value) : "—"} />
            {present.map(({ key, label, color, points }) => (
              <Line key={key} dataKey={key} name={label} type="monotone" stroke={color}
                strokeWidth={2} dot={points === 1 ? { r: 3 } : false} isAnimationActive={false} />
            ))}
            {present.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
          </LineChart>
        </ResponsiveContainer>
      )}
    </section>
  );
}
