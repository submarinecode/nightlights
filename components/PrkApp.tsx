"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Shell } from "./Shell";
import { PrkMap, type ScanReport } from "./PrkMap";
import { FLAG_LABEL, type Hotspot } from "@/lib/prk-scan";
import {
  QUALITY,
  dateFromDay,
  daysInYear,
  formatRad,
  parseRow,
  rollingMedian,
  sourceLabel,
  yearsBetween,
  type DayRow,
  type PrkAnomaly,
  type PrkIndex,
  type YearDoc,
} from "@/lib/prk";
import type { CountrySeries } from "@/lib/types";

function NightSpark({
  values,
  active,
  onPick,
}: {
  values: (number | null)[];
  active: number;
  onPick: (index: number) => void;
}) {
  const w = 320;
  const h = 52;
  const finite = values.filter((v): v is number => v != null);
  const max = Math.max(1, ...finite);
  const x = (i: number) => (values.length <= 1 ? 0 : (i / (values.length - 1)) * (w - 2) + 1);
  const y = (v: number) => h - 6 - (v / max) * (h - 14);
  const line = (series: (number | null)[]) => {
    let d = "";
    series.forEach((v, i) => {
      if (v == null) return;
      d += `${d ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
    });
    return d;
  };
  const med7 = rollingMedian(values, 7);
  const med30 = rollingMedian(values, 30);
  return (
    <svg
      className="night-spark"
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      onClick={(e) => {
        const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        const i = Math.round(((e.clientX - rect.left) / rect.width) * (values.length - 1));
        if (i >= 0 && i < values.length) onPick(i);
      }}
    >
      {values.map((v, i) =>
        v == null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={active === i ? 2.2 : 0.8} className="raw" />,
      )}
      <path d={line(med30)} className="med30" />
      <path d={line(med7)} className="med7" />
      {active >= 0 && <line x1={x(active)} x2={x(active)} y1={2} y2={h - 2} className="cursor" />}
    </svg>
  );
}

function Calendar({
  years,
  byDate,
  selected,
  baseline,
  onPick,
}: {
  years: number[];
  byDate: Map<string, DayRow>;
  selected: string | null;
  baseline: string | null;
  onPick: (iso: string, shift: boolean) => void;
}) {
  const cell = 4;
  const rowH = 16;
  const label = 36;
  const scored = [...byDate.values()].filter((row) => row.sum != null).map((row) => row.sum as number);
  scored.sort((a, b) => a - b);
  const scale = scored.length ? scored[Math.floor(scored.length * 0.95)] : 1;
  const width = label + 366 * cell;
  const height = Math.max(1, years.length) * rowH;

  function fill(row: DayRow | undefined): string {
    if (!row) return "transparent";
    if (row.q === 2) return "#243044";
    if (row.q === 3) return "#3d4a55";
    if (row.q === 1) return "#5c5348";
    if (row.q === 4) return "#16181c";
    const t = Math.max(0, Math.min(1, Math.log1p(row.sum ?? 0) / Math.log1p(Math.max(scale, 1))));
    const r = Math.round(62 + t * 193);
    const g = Math.round(28 + t * 148);
    const b = Math.round(10 + t * 70);
    return `rgb(${r} ${g} ${b})`;
  }

  return (
    <div className="cal-scroll">
      <svg
        className="cal"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Calendar of nightly radiance"
        onClick={(e) => {
          const svg = e.currentTarget;
          const rect = svg.getBoundingClientRect();
          const x = ((e.clientX - rect.left) / rect.width) * width;
          const y = ((e.clientY - rect.top) / rect.height) * height;
          const yi = Math.floor(y / rowH);
          const doy = Math.floor((x - label) / cell);
          const year = years[yi];
          if (year == null || doy < 0 || doy >= daysInYear(year)) return;
          const iso = dateFromDay(year, doy);
          if (!byDate.has(iso)) return;
          onPick(iso, e.shiftKey);
        }}
      >
        {years.map((year, yi) => (
          <g key={year}>
            <text x={0} y={yi * rowH + 11} className="cal-year">
              {year}
            </text>
            {Array.from({ length: daysInYear(year) }, (_, doy) => {
              const iso = dateFromDay(year, doy);
              const row = byDate.get(iso);
              const on = iso === selected;
              const base = iso === baseline;
              return (
                <rect
                  key={iso}
                  x={label + doy * cell}
                  y={yi * rowH + 3}
                  width={cell - 0.6}
                  height={rowH - 6}
                  fill={fill(row)}
                  stroke={on ? "#fff8f2" : base ? "#8ea4b8" : "transparent"}
                  strokeWidth={on || base ? 0.8 : 0}
                />
              );
            })}
          </g>
        ))}
      </svg>
    </div>
  );
}

export default function PrkApp({
  index,
  countries,
  initialDate,
  initialBaseline,
}: {
  index: PrkIndex;
  countries: CountrySeries[];
  initialDate: string | null;
  initialBaseline: string | null;
}) {
  const router = useRouter();
  const years = useMemo(
    () => yearsBetween(index.coverage.start, index.coverage.end),
    [index.coverage.start, index.coverage.end],
  );
  const [docs, setDocs] = useState<Record<number, DayRow[]>>({});
  const railYears = years.filter((y) => docs[y]?.length);
  const [date, setDate] = useState<string | null>(initialDate);
  const [baseline, setBaseline] = useState<string | null>(initialBaseline);
  const [playing, setPlaying] = useState(false);
  const [split, setSplit] = useState(0.5);
  const [zone, setZone] = useState<string>("country");
  const [diff, setDiff] = useState(false);
  const [radiusKm, setRadiusKm] = useState(8);
  const [focus, setFocus] = useState<{ lon: number; lat: number; zoom: number } | null>(null);
  const [scan, setScan] = useState<ScanReport | null>(null);
  const onScan = useCallback((report: ScanReport | null) => setScan(report), []);
  const onHotspot = useCallback((spot: Hotspot) => {
    setFocus({ lon: spot.lon, lat: spot.lat, zoom: 6 });
  }, []);
  useEffect(() => {
    let cancel = false;
    Promise.all(
      years.map(async (year) => {
        const res = await fetch(`/prk/y/${year}.json`);
        if (!res.ok) return [year, [] as DayRow[]] as const;
        const doc = (await res.json()) as YearDoc;
        return [year, doc.days.map(parseRow)] as const;
      }),
    ).then((rows) => {
      if (cancel) return;
      const next: Record<number, DayRow[]> = {};
      for (const [year, days] of rows) next[year] = [...days];
      setDocs(next);
    });
    return () => {
      cancel = true;
    };
  }, [index.coverage.end, index.coverage.nights, index.coverage.start, years]);

  const byDate = useMemo(() => {
    const map = new Map<string, DayRow>();
    for (const days of Object.values(docs)) for (const row of days) map.set(row.date, row);
    return map;
  }, [docs]);

  const ordered = useMemo(() => [...byDate.keys()].sort(), [byDate]);

  useEffect(() => {
    if (date && byDate.has(date)) return;
    if (!ordered.length) return;
    for (let i = ordered.length - 1; i >= 0; i--) {
      const row = byDate.get(ordered[i]);
      if (row?.q === 0 && (row.city?.[0] ?? 0) >= 100) {
        setDate(ordered[i]);
        return;
      }
    }
    for (let i = ordered.length - 1; i >= 0; i--) {
      const row = byDate.get(ordered[i]);
      if (row?.q === 0) {
        setDate(ordered[i]);
        return;
      }
    }
    setDate(ordered[ordered.length - 1]);
  }, [byDate, date, index.coverage.end, ordered]);

  useEffect(() => {
    if (!date) return;
    const q = baseline ? `?d=${date}&b=${baseline}` : `?d=${date}`;
    router.replace(`/country/PRK${q}`, { scroll: false });
  }, [baseline, date, router]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setDate((current) => {
        if (!current || ordered.length === 0) return current;
        const i = ordered.indexOf(current);
        if (i < 0 || i >= ordered.length - 1) {
          setPlaying(false);
          return current;
        }
        return ordered[i + 1];
      });
    }, 140);
    return () => window.clearInterval(id);
  }, [ordered, playing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (!ordered.length || !date) return;
      const i = ordered.indexOf(date);
      if (e.key === "ArrowRight" && i >= 0 && i < ordered.length - 1) {
        e.preventDefault();
        setDate(ordered[i + 1]);
      } else if (e.key === "ArrowLeft" && i > 0) {
        e.preventDefault();
        setDate(ordered[i - 1]);
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [date, ordered]);

  const live = useMemo(() => {
    if (!ordered.length) return index.coverage;
    const names = ["good", "poor", "cloud", "snow", "missing"] as const;
    const counts = { good: 0, poor: 0, cloud: 0, snow: 0, missing: 0 };
    for (const iso of ordered) counts[names[byDate.get(iso)?.q ?? 4] ?? "missing"]++;
    return { ...index.coverage, start: ordered[0], end: ordered[ordered.length - 1], nights: ordered.length, ...counts };
  }, [byDate, index.coverage, ordered]);
  const row = date ? byDate.get(date) : undefined;
  const year = date ? Number(date.slice(0, 4)) : years[years.length - 1] || new Date().getUTCFullYear();
  const yearDays = docs[year] ?? [];
  const activeIndex = date ? yearDays.findIndex((d) => d.date === date) : -1;

  function valuesFor(days: DayRow[], id: string): (number | null)[] {
    return days.map((d) => {
      if (d.q !== 0 || d.sum == null) return null;
      if (id === "country") return d.sum;
      const pi = index.provinces.findIndex((p) => p.id === id);
      if (pi >= 0) return d.prov?.[pi] ?? null;
      const ci = index.cities.findIndex((c) => c.id === id);
      if (ci >= 0) {
        const v = d.city?.[ci];
        return v == null ? null : v;
      }
      return null;
    });
  }

  function jumpYear(next: number) {
    const days = docs[next];
    if (!days?.length) return;
    const monthDay = date?.slice(5) ?? "01-01";
    const exact = days.find((d) => d.date.slice(5) === monthDay);
    setDate(exact?.date ?? days[0].date);
    setPlaying(false);
  }

  const quality = row ? QUALITY[row.q] ?? "missing" : null;
  const cov = live;
  const zoneName =
    zone === "country"
      ? "North Korea"
      : index.provinces.find((p) => p.id === zone)?.name || index.cities.find((c) => c.id === zone)?.name || zone;

  return (
    <Shell
      countries={countries}
      years={railYears.length ? railYears : years}
      year={year}
      baseline={null}
      playing={playing}
      photo={false}
      showPhoto={false}
      bindKeys={false}
      foot={sourceLabel(index)}
      hint="← → night · space play · shift-click the calendar to compare"
      onYear={jumpYear}
      onBaseline={() => setBaseline(null)}
      onTogglePlay={() => setPlaying((v) => !v)}
      onTogglePhoto={() => {}}
      stage={
        <>
          <PrkMap
            index={index}
            date={date}
            compare={baseline}
            split={split}
            quality={quality}
            zone={zone}
            focus={focus}
            diff={diff && !!baseline && baseline !== date}
            radiusKm={radiusKm}
            onSplit={setSplit}
            onScan={onScan}
            onHotspot={onHotspot}
          />
          <div className="stage-copy prk-copy">
            <p className="kicker">{index.source === "VNP46A2" ? "Calibrated radiance" : "GIBS fallback"}</p>
            <h1>{date ?? "—"}</h1>
            <p className="coverage-inline">Covered: {spans(ordered)}</p>
            <p>
              {diff && baseline && baseline !== date
                ? `Diff of ${date} minus ${baseline}. Orange brightened, blue dimmed, only where both pixels were clear.`
                : baseline && baseline !== date
                ? `Left is ${baseline}. Right is ${date}. Drag the divider.`
                : baseline
                  ? `Left stays on ${baseline}. Move to another night.`
                  : "Compare keeps this night on the left."}
            </p>
          </div>
          <div className="prk-scrub">
            <button type="button" onClick={() => setPlaying((v) => !v)} aria-pressed={playing}>
              {playing ? "Pause" : "Play"}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0, ordered.length - 1)}
              value={Math.max(0, date ? ordered.indexOf(date) : 0)}
              aria-label="Night"
              onChange={(e) => {
                setPlaying(false);
                setDate(ordered[Number(e.target.value)] ?? date);
              }}
            />
            <button
              type="button"
              onClick={() => setBaseline(baseline === date ? null : date)}
              disabled={!date}
            >
              {baseline ? "Clear compare" : "Compare"}
            </button>
            <button
              type="button"
              aria-pressed={diff}
              disabled={!baseline || baseline === date}
              onClick={() => setDiff((v) => !v)}
            >
              {diff ? "Split" : "Diff"}
            </button>
            <button type="button" onClick={() => setFocus(null)}>
              Fit
            </button>
          </div>
        </>
      }
      panel={
        <div className="dossier prk-dossier">
          <header className="dossier-head">
            <p className="kicker">
              <Link href="/">World</Link>
              <span> / PRK</span>
            </p>
            <h2>North Korea</h2>
            <p className="source-pill">{sourceLabel(index)}</p>
            <p className="lede">
              Sum of radiance at or above {index.threshold} nW/cm²/sr, times pixel area ({index.unit}). Lit area is the
              ground area of those pixels. The border trim and the quality flags are on the method page.
            </p>
            <p className="coverage">
              Covered range: {spans(ordered)}. Nights outside that range are not in this build. {cov.nights.toLocaleString()}{" "}
              nights on file · {cov.good.toLocaleString()} clear · {cov.cloud.toLocaleString()} cloudy ·{" "}
              {cov.snow.toLocaleString()} snow · {cov.poor.toLocaleString()} poor · {cov.missing.toLocaleString()} missing.
            </p>
          </header>
          <div className="kpis">
            <div>
              <span>{zoneName} radiance</span>
              <strong>{row?.sum == null || zone !== "country" ? zoneReadout(row, zone, index) : formatRad(row.sum)}</strong>
              <em>{row && row.q !== 0 ? `${quality} · not scored` : index.unit}</em>
            </div>
            <div>
              <span>Lit area</span>
              <strong>{row?.lit == null || zone !== "country" ? "—" : `${formatRad(row.lit)}`}</strong>
              <em>{zone === "country" && row?.lit != null ? "km² above the threshold" : "country total only"}</em>
            </div>
            <div>
              <span>This night</span>
              <strong>{quality ?? "—"}</strong>
              <em>
                {row?.q === 0 ? "scored" : "flagged, left out of the medians"}
              </em>
            </div>
          </div>

          <h3 className="block-title">{year} · {zoneName}</h3>
          <p className="spark-key">
            <i className="dot" /> raw clear nights <i className="swatch med7" /> 7-day median <i className="swatch med30" /> 30-day median
          </p>
          <NightSpark
            values={valuesFor(yearDays, zone)}
            active={activeIndex}
            onPick={(i) => {
              const next = yearDays[i];
              if (next) {
                setPlaying(false);
                setDate(next.date);
              }
            }}
          />

          <h3 className="block-title">Calendar</h3>
          <Calendar
            years={years.filter((y) => docs[y]?.length)}
            byDate={byDate}
            selected={date}
            baseline={baseline}
            onPick={(iso, shift) => {
              setPlaying(false);
              if (shift) setBaseline(baseline === iso ? null : iso);
              else setDate(iso);
            }}
          />
          <p className="cal-key">
            Sodium is clear-night radiance. Blue is cloud, grey is snow, brown is poor quality, and a gap was not in the archive.
          </p>

          <h3 className="block-title">Provinces</h3>
          <ul className="multi">
            {index.provinces.map((prov) => (
              <li key={prov.id}>
                <button
                  type="button"
                  className={zone === prov.id ? "on" : ""}
                  onClick={() => {
                    setZone(prov.id);
                    setFocus(null);
                  }}
                >
                  <span>{prov.name}</span>
                  <NightSpark values={valuesFor(yearDays, prov.id)} active={activeIndex} onPick={() => setZone(prov.id)} />
                </button>
              </li>
            ))}
          </ul>
          <h3 className="block-title">Cities</h3>
          <ul className="multi">
            {index.cities.map((city) => (
              <li key={city.id}>
                <button
                  type="button"
                  className={zone === city.id ? "on" : ""}
                  onClick={() => {
                    setZone(city.id);
                    setFocus({ lon: city.lon, lat: city.lat, zoom: 7 });
                  }}
                >
                  <span>
                    {city.name}
                    <small>{city.km} km</small>
                  </span>
                  <NightSpark values={valuesFor(yearDays, city.id)} active={activeIndex} onPick={() => setZone(city.id)} />
                </button>
              </li>
            ))}
          </ul>

          <h3 className="block-title">Scanner</h3>
          <p className="lede">
            Hover or click the map to read the calibrated pixel. A radius scan uses the pinned point. Hotspots are
            connected clear pixels at or above {index.threshold} nW/cm²/sr, at least four pixels. Diff paints only
            pixels observed on both nights, and only when the change is at least 2 nW. No cause is attached.
          </p>
          <label className="scan-radius">
            Radius {radiusKm} km
            <input
              type="range"
              min={2}
              max={40}
              value={radiusKm}
              onChange={(e) => setRadiusKm(Number(e.target.value))}
            />
          </label>
          {!scan && <p className="empty">Native raster loads after the preview.</p>}
          {scan?.error && <p className="empty">Native raster unavailable: {scan.error}. The preview image is still the 8× average.</p>}
          {scan?.ready && (
            <>
              <div className="kpis scan-kpis">
                <div>
                  <span>Peak</span>
                  <strong>{scan.metrics.peak.toFixed(1)}</strong>
                  <em>nW/cm²/sr, clear pixels</em>
                </div>
                <div>
                  <span>Lit pixels</span>
                  <strong>{scan.metrics.litPixels.toLocaleString()}</strong>
                  <em>{scan.metrics.litKm2.toFixed(0)} km²</em>
                </div>
                <div>
                  <span>Core share</span>
                  <strong>{(scan.metrics.coreShare * 100).toFixed(0)}%</strong>
                  <em>radiance at or above 10 nW</em>
                </div>
              </div>
              <p className="cal-key">
                Brightest 10% of lit pixels hold {(scan.metrics.concentration * 100).toFixed(0)}% of integrated radiance.
                Faint clear pixels between 0.5 and {index.threshold} nW are {(scan.metrics.faintShare * 100).toFixed(1)}% of
                observed land. Cloud {(scan.metrics.cloudShare * 100).toFixed(0)}% · snow {(scan.metrics.snowShare * 100).toFixed(0)}% ·
                poor {(scan.metrics.poorShare * 100).toFixed(0)}%. Lunar irradiance median{" "}
                {Number.isFinite(scan.lunar) ? scan.lunar.toFixed(1) : "not in this granule"}. Tiles mosaicked: {scan.tiles}.
                The file has no stray-light flag, so faint glow is reported and not removed from the score.
              </p>
              {scan.inspect && (
                <p className="scan-read">
                  {scan.inspect.lon.toFixed(4)}°, {scan.inspect.lat.toFixed(4)}° · pixel {scan.inspect.col},{scan.inspect.row} ·{" "}
                  {scan.inspect.radiance == null ? "no retrieval" : `${scan.inspect.radiance.toFixed(2)} nW/cm²/sr`} ·{" "}
                  {FLAG_LABEL[scan.inspect.flag] ?? "unknown"}
                  {scan.inspect.baseline != null ? ` · baseline ${scan.inspect.baseline.toFixed(2)}` : ""}
                  {scan.inspect.delta != null ? ` · Δ ${scan.inspect.delta > 0 ? "+" : ""}${scan.inspect.delta.toFixed(2)}` : ""}
                </p>
              )}
              {scan.radius && (
                <p className="scan-read">
                  Radius: {scan.radius.observed}/{scan.radius.pixels} pixels observed · peak {scan.radius.peak.toFixed(1)} ·
                  mean {scan.radius.mean == null ? "—" : scan.radius.mean.toFixed(2)} · integrated {scan.radius.integrated.toFixed(1)}
                  {scan.radius.delta != null ? ` · Δ ${scan.radius.delta > 0 ? "+" : ""}${scan.radius.delta.toFixed(1)}` : ""}
                </p>
              )}
              <ul className="hotspots">
                {scan.hotspots.slice(0, 12).map((spot) => (
                  <li key={spot.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setFocus({ lon: spot.lon, lat: spot.lat, zoom: 6 });
                      }}
                    >
                      <b>{spot.name}</b>
                      <span>
                        {spot.lon.toFixed(2)}°, {spot.lat.toFixed(2)}° · {spot.areaKm2.toFixed(1)} km² · peak {spot.peak.toFixed(1)}
                      </span>
                      <em>
                        {spot.integrated.toFixed(1)}
                        {spot.delta != null ? ` · Δ ${spot.delta > 0 ? "+" : ""}${spot.delta.toFixed(1)}` : ""}
                      </em>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="lede">
            {seasonalLine(byDate, date, zone, index)}
          </p>

          <h3 className="block-title">Anomalies</h3>
          <p className="lede">
            A night is listed when it sits at least six median-absolute-deviations, and 40%, away from the previous 30
            clear nights. A province or city with less than half its area observed is left blank, not scored as zero.
            No cause is attached.
          </p>
          <AnomalyList title="Drops" rows={index.anomalies.drops} onPick={setDate} />
          <AnomalyList title="Spikes" rows={index.anomalies.spikes} onPick={setDate} />
        </div>
      }
    />
  );
}

function spans(dates: string[]): string {
  if (!dates.length) return "no nights on file";
  const parts: string[] = [];
  let start = dates[0];
  let prev = dates[0];
  const push = () => parts.push(start === prev ? start : `${start} → ${prev}`);
  for (const iso of dates.slice(1)) {
    if ((Date.parse(iso) - Date.parse(prev)) / 86400000 > 5) {
      push();
      start = iso;
    }
    prev = iso;
  }
  push();
  return parts.join(" · ");
}

function zoneValue(row: DayRow, zone: string, index: PrkIndex): number | null {
  if (row.q !== 0) return null;
  if (zone === "country") return row.sum;
  const pi = index.provinces.findIndex((p) => p.id === zone);
  if (pi >= 0) return row.prov?.[pi] ?? null;
  const ci = index.cities.findIndex((c) => c.id === zone);
  if (ci >= 0) return row.city?.[ci] ?? null;
  return null;
}

function seasonalLine(
  byDate: Map<string, DayRow>,
  date: string | null,
  zone: string,
  index: PrkIndex,
): string {
  if (!date) return "";
  const row = byDate.get(date);
  const value = row ? zoneValue(row, zone, index) : null;
  if (value == null) return "Seasonal check needs a scored night.";
  const month = date.slice(5, 7);
  const year = date.slice(0, 4);
  const seasonal: number[] = [];
  const rolling: number[] = [];
  const dates = [...byDate.keys()].sort();
  const at = dates.indexOf(date);
  for (const iso of dates) {
    if (iso.slice(5, 7) !== month || iso.slice(0, 4) === year) continue;
    const other = byDate.get(iso);
    const v = other ? zoneValue(other, zone, index) : null;
    if (v != null) seasonal.push(v);
  }
  for (let i = at - 1; i >= 0 && rolling.length < 30; i--) {
    const other = byDate.get(dates[i]);
    const v = other ? zoneValue(other, zone, index) : null;
    if (v != null) rolling.push(v);
  }
  const med = (xs: number[]) => {
    if (xs.length < 5) return null;
    const copy = [...xs].sort((a, b) => a - b);
    return copy[Math.floor((copy.length - 1) / 2)];
  };
  const mad = (xs: number[], center: number) => {
    const dev = xs.map((v) => Math.abs(v - center)).sort((a, b) => a - b);
    return dev[Math.floor((dev.length - 1) / 2)];
  };
  const s = med(seasonal);
  const r = med(rolling);
  const parts = [`This night ${formatRad(value)}.`];
  if (s != null) {
    const spread = mad(seasonal, s) || 1;
    const z = (value - s) / spread;
    parts.push(`Same month, other years: median ${formatRad(s)} over ${seasonal.length} nights, ${(value - s) >= 0 ? "+" : ""}${(((value - s) / Math.max(s, 1e-6)) * 100).toFixed(0)}%, ${z.toFixed(1)} MAD.`);
  } else parts.push("Same-month baseline needs five scored nights in other years.");
  if (r != null) {
    const spread = mad(rolling, r) || 1;
    const z = (value - r) / spread;
    parts.push(`Previous 30 clear nights: median ${formatRad(r)}, ${z.toFixed(1)} MAD.`);
  }
  return parts.join(" ");
}

function zoneReadout(row: DayRow | undefined, zone: string, index: PrkIndex): string {
  if (!row || row.q !== 0) return "—";
  if (zone === "country") return row.sum == null ? "—" : formatRad(row.sum);
  const pi = index.provinces.findIndex((p) => p.id === zone);
  if (pi >= 0) return row.prov?.[pi] == null ? "—" : formatRad(row.prov[pi]);
  const ci = index.cities.findIndex((c) => c.id === zone);
  if (ci >= 0) {
    const v = row.city?.[ci];
    return v == null ? "—" : formatRad(v);
  }
  return "—";
}

function AnomalyList({
  title,
  rows,
  onPick,
}: {
  title: string;
  rows: PrkAnomaly[];
  onPick: (iso: string) => void;
}) {
  if (!rows.length) {
    return (
      <p className="empty">
        {title}: none yet. The list needs a run of clear nights.
      </p>
    );
  }
  return (
    <div className="anoms">
      <h4>{title}</h4>
      <ol>
        {rows.map((row) => (
          <li key={`${row.d}-${row.id}`}>
            <button type="button" onClick={() => onPick(row.d)}>
              <b>{row.d}</b>
              <span>{row.zone}</span>
              <em>
                {formatRad(row.value)} vs {formatRad(row.baseline)} · {row.pct > 0 ? "+" : ""}
                {row.pct.toFixed(0)}%
              </em>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
