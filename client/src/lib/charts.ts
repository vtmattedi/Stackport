import type { ReactNode } from "react";

export const CHART_TICK = { fill: "#7d8590", fontSize: 11 };
export const CHART_GRID_COLOR = "#30363d";
export const RESOURCE_CHART_MARGIN = { top: 10, right: 16, left: 2, bottom: 0 };
export const CHART_TOOLTIP_STYLE: React.CSSProperties = {
  background: "#161b22",
  border: "1px solid #30363d",
  borderRadius: 6,
  padding: "8px 12px",
  fontSize: 12,
  color: "#e6edf3",
};

export function formatChartTick(ts: ReactNode): string {
  const d = new Date(String(ts));
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function formatMemory(mib: number): string {
  if (mib > 0 && mib < 1) return `${Number((mib * 1024).toFixed(1))} KiB`;
  return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${Math.round(mib)} MiB`;
}

export function formatPercentValue(value: unknown): string {
  return typeof value === "number" ? `${value.toFixed(1)}%` : "—";
}

export function formatPercentTick(value: number): string {
  return `${Number(value.toFixed(1))}%`;
}

/** The series with the highest averages, highest first. A chart with a line per project stops being readable after a few. */
export function busiestSeries<T extends { values: Array<number | null> }>(series: T[], limit: number): T[] {
  const average = ({ values }: T) => {
    const known = values.filter((value) => value !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : -1;
  };
  return series.map((item) => ({ item, average: average(item) })).sort((a, b) => b.average - a.average).slice(0, limit).map(({ item }) => item);
}
