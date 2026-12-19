import type { CountrySeries, RegionSeries } from "./types";

export function formatInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function formatSum(n: number): string {
  const sign = n < 0 ? "−" : "";
  const v = Math.abs(n);
  if (v >= 1e9) return `${sign}${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${sign}${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return sign + Math.round(v).toLocaleString("en-US");
  return sign + Math.round(v).toLocaleString("en-US");
}

export function formatKm(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M km²`;
  return `${Math.round(n).toLocaleString("en-US")} km²`;
}

/** Percent change. Null when the start is too small to be a rate. */
export function changePct(start: number, end: number, floor = 80): number | null {
  if (!(start >= floor)) return null;
  return ((end - start) / start) * 100;
}

export function formatPct(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(1)}%`;
}

export function perMillion(sum: number, pop: number | null): number | null {
  if (!pop || pop <= 0) return null;
  return (sum / pop) * 1e6;
}

export function yearIndex(years: number[], year: number): number {
  const i = years.indexOf(year);
  return i < 0 ? years.length - 1 : i;
}

export function meanLit(sum: number, lit: number): number | null {
  if (!(lit > 0)) return null;
  return sum / lit;
}

export function litShare(lit: number, land: number): number | null {
  if (!(land > 0)) return null;
  return (lit / land) * 100;
}

export function rankOf(countries: CountrySeries[], iso3: string, index: number): number | null {
  const rows = countries
    .filter((c) => !c.low)
    .map((c) => ({ iso3: c.iso3, sum: c.sum[index] ?? 0 }))
    .sort((a, b) => b.sum - a.sum);
  const i = rows.findIndex((r) => r.iso3 === iso3);
  return i < 0 ? null : i + 1;
}

export function rankedCountries(countries: CountrySeries[], index: number, mode: "sum" | "lit" | "change") {
  const first = 0;
  return [...countries]
    .filter((c) => !c.low)
    .map((c) => ({
      country: c,
      sum: c.sum[index] ?? 0,
      lit: c.lit[index] ?? 0,
      change: changePct(c.sum[first] ?? 0, c.sum[index] ?? 0),
    }))
    .sort((a, b) => {
      if (mode === "lit") return b.lit - a.lit;
      if (mode === "change") return (b.change ?? -1e9) - (a.change ?? -1e9);
      return b.sum - a.sum;
    });
}

export type RegionSort = "sum" | "lit" | "share" | "change";

export function sortRegions(regions: RegionSeries[], index: number, mode: RegionSort) {
  const first = 0;
  return [...regions].sort((a, b) => {
    const av = metric(a, index, first, mode);
    const bv = metric(b, index, first, mode);
    return bv - av;
  });
}

function metric(r: RegionSeries, index: number, first: number, mode: RegionSort): number {
  if (mode === "lit") return r.lit[index] ?? 0;
  if (mode === "share") return litShare(r.lit[index] ?? 0, r.land) ?? -1;
  if (mode === "change") return changePct(r.sum[first] ?? 0, r.sum[index] ?? 0) ?? -1e9;
  return r.sum[index] ?? 0;
}
