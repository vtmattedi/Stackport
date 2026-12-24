/** The series with the highest averages, highest first. A chart with a line per project stops being readable after a few. */
export function busiestSeries<T extends { values: Array<number | null> }>(series: T[], limit: number): T[] {
  const average = ({ values }: T) => {
    const known = values.filter((value) => value !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : -1;
  };
  return series.map((item) => ({ item, average: average(item) })).sort((a, b) => b.average - a.average).slice(0, limit).map(({ item }) => item);
}
