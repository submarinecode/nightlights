export type PrkAnomaly = {
  d: string;
  zone: string;
  id: string;
  value: number;
  baseline: number;
  pct: number;
};

export type PrkIndex = {
  source: "VNP46A2" | "GIBS";
  product: string;
  variable: string;
  unit: string;
  litUnit: string;
  threshold: number;
  preview: { width: number; height: number; scale: number; cap: number };
  bbox: [number, number, number, number];
  coverage: {
    start: string | null;
    end: string | null;
    nights: number;
    ranges?: string;
    good: number;
    poor: number;
    cloud: number;
    snow: number;
    missing: number;
  };
  provinces: { id: string; name: string }[];
  cities: { id: string; name: string; lon: number; lat: number; km: number }[];
  monthly: { m: string; sum: number; nights: number }[];
  anomalies: { drops: PrkAnomaly[]; spikes: PrkAnomaly[] };
  erosionKm: { country: number; city: number };
  note: string;
};

export type DayRow = {
  date: string;
  q: number;
  sum: number | null;
  lit: number | null;
  prov: number[] | null;
  city: (number | null)[] | null;
};

export type YearDoc = {
  source: string;
  year: number;
  threshold: number;
  unit: string;
  provinces: string[];
  cities: string[];
  days: unknown[][];
};

export const QUALITY = ["clear", "poor", "cloudy", "snow", "missing"] as const;

export function parseRow(raw: unknown[]): DayRow {
  const date = String(raw[0]);
  const q = Number(raw[1]);
  if (q !== 0 || raw.length < 4) return { date, q, sum: null, lit: null, prov: null, city: null };
  return {
    date,
    q,
    sum: Number(raw[2]),
    lit: Number(raw[3]),
    prov: Array.isArray(raw[4]) ? (raw[4] as number[]) : null,
    city: Array.isArray(raw[6]) ? (raw[6] as (number | null)[]) : null,
  };
}

export function stamp(iso: string): string {
  return iso.replaceAll("-", "");
}

export function yearsBetween(start: string | null, end: string | null): number[] {
  if (!start || !end) return [];
  const a = Number(start.slice(0, 4));
  const b = Number(end.slice(0, 4));
  const years: number[] = [];
  for (let y = a; y <= b; y++) years.push(y);
  return years;
}

export function dayOfYear(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000);
}

export function dateFromDay(year: number, doy: number): string {
  const t = new Date(Date.UTC(year, 0, 1 + doy));
  return t.toISOString().slice(0, 10);
}

export function daysInYear(year: number): number {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365;
}

/** Trailing median of scored nights inside a calendar window. Gaps stay empty. */
export function rollingMedian(values: (number | null)[], window: number): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  const need = Math.min(3, window);
  for (let i = 0; i < values.length; i++) {
    const bucket: number[] = [];
    for (let j = Math.max(0, i - window + 1); j <= i; j++) {
      const v = values[j];
      if (v != null) bucket.push(v);
    }
    if (bucket.length < need) continue;
    bucket.sort((a, b) => a - b);
    out[i] = bucket[Math.floor((bucket.length - 1) / 2)];
  }
  return out;
}

export function formatRad(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10000) return `${(value / 1000).toFixed(1)}k`;
  if (abs >= 100) return value.toFixed(0);
  return value.toFixed(1);
}

export function sourceLabel(index: PrkIndex): string {
  if (index.source === "VNP46A2") {
    return "Black Marble VNP46A2 Collection 002 · DNB_BRDF-Corrected_NTL";
  }
  return "GIBS 8-bit visualization index · not calibrated radiance";
}
