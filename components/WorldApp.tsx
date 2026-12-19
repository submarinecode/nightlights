"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Shell } from "./Shell";
import WorldSwipe from "./WorldSwipe";
import { Delta, Spark, TrendChart } from "./Charts";
import { useYearState } from "@/lib/useYear";
import { changePct, formatInt, formatKm, formatPct, formatSum, litShare, perMillion, rankedCountries, yearIndex } from "@/lib/stats";
import type { WorldData } from "@/lib/types";

const Globe = dynamic(() => import("./Globe"), { ssr: false });

type Mode = "sum" | "lit" | "change";

function query(year: number, baseline: number | null, photo: boolean, extra?: Record<string, string>) {
  const p = new URLSearchParams();
  p.set("y", String(year));
  if (baseline != null) p.set("b", String(baseline));
  if (photo) p.set("photo", "1");
  if (extra) {
    for (const [key, value] of Object.entries(extra)) p.set(key, value);
  }
  return p.toString();
}

export default function WorldApp({
  world,
  initialYear,
  initialBaseline,
  initialPhoto,
}: {
  world: WorldData;
  initialYear: number;
  initialBaseline: number | null;
  initialPhoto: boolean;
}) {
  const router = useRouter();
  const years = world.years;
  const { year, baseline, setYear, setBaseline, playing, setPlaying, photo, togglePhoto } = useYearState(
    years,
    initialYear,
    initialBaseline,
    initialPhoto,
  );
  const [mode, setMode] = useState<Mode>("sum");
  const [hover, setHover] = useState<{ iso3: string; x: number; y: number } | null>(null);
  const [open, setOpen] = useState<"bright" | "dim">("bright");
  const yi = yearIndex(years, year);
  const bi = baseline == null ? -1 : yearIndex(years, baseline);
  const start = bi >= 0 ? bi : 0;
  const global = world.global;
  const sum = global.sum[yi] ?? 0;
  const lit = global.lit[yi] ?? 0;
  const share = litShare(lit, global.land);
  const pop = global.pop[yi] ?? 0;
  const delta = changePct(global.sum[start] ?? 0, sum);
  const rows = useMemo(() => {
    if (mode === "change" && bi >= 0) {
      return [...world.countries]
        .filter((c) => !c.low)
        .map((c) => ({
          country: c,
          sum: c.sum[yi] ?? 0,
          lit: c.lit[yi] ?? 0,
          change: changePct(c.sum[bi] ?? 0, c.sum[yi] ?? 0),
        }))
        .sort((a, b) => (b.change ?? -1e9) - (a.change ?? -1e9))
        .slice(0, 18);
    }
    return rankedCountries(world.countries, yi, mode).slice(0, 18);
  }, [world.countries, mode, yi, bi]);
  const hovered = hover ? world.countries.find((c) => c.iso3 === hover.iso3) : undefined;
  const photoYear = year === 2012 ? 2012 : 2016;
  const texture = photo ? `/textures/nasa/${photoYear}.jpg` : `/textures/globe/${year}.jpg`;
  const q = query(year, baseline, photo);

  return (
    <Shell
      countries={world.countries}
      years={years}
      year={year}
      baseline={baseline}
      playing={playing}
      photo={photo}
      onYear={(next) => {
        if (!photo) setYear(next);
      }}
      onBaseline={(next) => {
        if (!photo) setBaseline(next === year ? null : next);
      }}
      onTogglePlay={() => {
        if (photo) return;
        if (!playing && year === years[years.length - 1]) setYear(years[0]);
        setPlaying((on) => !on);
      }}
      onTogglePhoto={togglePhoto}
      stage={
        <>
          {baseline == null ? (
            <Globe
              year={year}
              textureUrl={texture}
              countries={world.countries}
              onHover={setHover}
              onSelect={(iso3) => router.push(`/country/${iso3}?${q}`)}
            />
          ) : (
            <WorldSwipe before={photo ? 2012 : baseline} after={photo ? 2016 : year} photo={photo} />
          )}
          {hovered && baseline == null && hover && (
            <aside className="tip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
              <strong>{hovered.name}</strong>
              <span>{hovered.iso3}</span>
              <b>{formatSum(hovered.sum[yi] ?? 0)}</b>
              <em>{hovered.low ? "low sample" : formatKm(hovered.lit[yi] ?? 0)}</em>
            </aside>
          )}
          <div className="stage-copy">
            <p className="kicker">{photo ? "NASA photograph" : "Annual composite"}</p>
            <h1>{photo ? "Black Marble" : year}</h1>
            <p>
              {photo
                ? "Two winter photographs. The charts stay on the seasonal index."
                : baseline == null
                  ? "Shift-click a year to set a baseline, then drag the night apart."
                  : `Baseline ${baseline}. Drag the divider.`}
            </p>
          </div>
        </>
      }
      panel={
        <div className="dossier">
          <header className="dossier-head">
            <p className="kicker">World</p>
            <h2>Night index</h2>
            <p className="lede">
              Light above the ocean floor, weighted by the area of each pixel. The unit is the GIBS 8-bit stretch, not radiance.
            </p>
            <Link href="/country/PRK" className="prk-entry">
              <span>Daily</span>
              <strong>North Korea</strong>
              <em>Black Marble radiance, night by night</em>
            </Link>
          </header>
          <div className="kpis">
            <div>
              <span>Light sum</span>
              <strong>{formatSum(sum)}</strong>
              <Delta pct={delta} />
            </div>
            <div>
              <span>Lit land</span>
              <strong>{formatKm(lit)}</strong>
              <em>{share == null ? "—" : `${share.toFixed(1)}% of sampled land`}</em>
            </div>
            <div>
              <span>Per million people</span>
              <strong>{pop > 0 ? formatInt(perMillion(global.sumWithPop[yi] ?? 0, pop) ?? 0) : "—"}</strong>
              <em>{pop > 0 ? `${formatInt(pop)} counted` : "population missing"}</em>
            </div>
          </div>
          <TrendChart years={years} values={global.sum} active={year} />
          <div className="seg" role="tablist" aria-label="Rank countries">
            {(
              [
                ["sum", "Brightest"],
                ["lit", "Most lit land"],
                ["change", bi >= 0 ? `Since ${years[bi]}` : `Since ${years[0]}`],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={mode === id ? "on" : ""} onClick={() => setMode(id)} type="button">
                {label}
              </button>
            ))}
          </div>
          <ol className="rank">
            {rows.map((row, i) => (
              <li key={row.country.iso3}>
                <Link href={`/country/${row.country.iso3}?${q}`}>
                  <span className="n">{String(i + 1).padStart(2, "0")}</span>
                  <span className="who">
                    <b>{row.country.name}</b>
                    <em>{row.country.iso3}</em>
                  </span>
                  <Spark values={row.country.sum} />
                  <span className="fig">
                    {mode === "lit" ? formatKm(row.lit) : mode === "change" ? formatPct(row.change) : formatSum(row.sum)}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
          <section className="movers">
            <div className="seg">
              <button className={open === "bright" ? "on" : ""} type="button" onClick={() => setOpen("bright")}>
                Brightening
              </button>
              <button className={open === "dim" ? "on" : ""} type="button" onClick={() => setOpen("dim")}>
                Dimming
              </button>
            </div>
            <ul>
              {(open === "bright" ? world.regionMovers.brightening : world.regionMovers.dimming).map((m) => (
                <li key={`${m.iso3}-${m.id}`}>
                  <Link href={`/country/${m.iso3}?${query(year, baseline, photo, { r: m.id })}`}>
                    <b>{m.name}</b>
                    <em>
                      {m.country} · {formatSum(m.a)} → {formatSum(m.b)}
                    </em>
                  </Link>
                  <span className={m.pct >= 0 ? "up" : "down"}>{formatPct(m.pct)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      }
    />
  );
}
