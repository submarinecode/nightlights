"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Shell } from "./Shell";
import CountryMap from "./CountryMap";
import { Delta, TrendChart } from "./Charts";
import { useYearState } from "@/lib/useYear";
import {
  changePct,
  formatInt,
  formatKm,
  formatPct,
  formatSum,
  litShare,
  meanLit,
  perMillion,
  rankOf,
  sortRegions,
  yearIndex,
  type RegionSort,
} from "@/lib/stats";
import type { CountrySeries, RegionSeries, WorldData } from "@/lib/types";

export default function CountryApp({
  world,
  country,
  regions,
  initialYear,
  initialBaseline,
  initialPhoto,
  initialRegion,
  dailyNote,
}: {
  world: WorldData;
  country: CountrySeries;
  regions: RegionSeries[];
  initialYear: number;
  initialBaseline: number | null;
  initialPhoto: boolean;
  initialRegion: string | null;
  dailyNote?: string;
}) {
  const years = world.years;
  const { year, baseline, setYear, setBaseline, playing, setPlaying, photo, togglePhoto } = useYearState(
    years,
    initialYear,
    initialBaseline,
    initialPhoto,
  );
  const [sort, setSort] = useState<RegionSort>("sum");
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(
    initialRegion && regions.some((r) => r.id === initialRegion) ? initialRegion : null,
  );
  const yi = yearIndex(years, year);
  const bi = baseline == null ? -1 : yearIndex(years, baseline);
  const start = bi >= 0 ? bi : 0;
  const sum = country.sum[yi] ?? 0;
  const lit = country.lit[yi] ?? 0;
  const pop = country.pop[yi];
  const delta = changePct(country.sum[start] ?? 0, sum);
  const rank = rankOf(world.countries, country.iso3, yi);
  const activeId = hover ?? selected;
  const active = regions.find((r) => r.id === activeId) ?? null;
  const rows = useMemo(() => sortRegions(regions, yi, sort), [regions, yi, sort]);
  const swings = useMemo(() => {
    const scored = regions
      .map((r) => ({ region: r, pct: changePct(r.sum[start] ?? 0, r.sum[yi] ?? 0) }))
      .filter((row): row is { region: RegionSeries; pct: number } => row.pct != null && !row.region.low);
    const up = [...scored].sort((a, b) => b.pct - a.pct).slice(0, 5);
    const down = [...scored].sort((a, b) => a.pct - b.pct).slice(0, 5);
    return { up, down };
  }, [regions, start, yi]);

  function choose(id: string | null) {
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("r", id);
    else url.searchParams.delete("r");
    const next = `${url.pathname}${url.search}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, "", next);
    }
  }

  const sorts: { id: RegionSort; label: string }[] = [
    { id: "sum", label: "Light" },
    { id: "lit", label: "Lit area" },
    { id: "share", label: "Share" },
    { id: "change", label: "Change" },
  ];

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
          <CountryMap
            country={country}
            regions={regions}
            year={year}
            baseline={baseline}
            photo={photo}
            grade={world.method.grade}
            backgrounds={world.method.backgrounds}
            activeId={activeId}
            onActive={setHover}
          />
          <div className="stage-copy">
            <p className="kicker">
              {country.continent || "Country"}
              {country.subregion ? ` · ${country.subregion}` : ""}
            </p>
            <h1>{country.name}</h1>
            <p>
              {rank ? `Rank ${rank} of ${world.countries.filter((c) => !c.low).length} by light sum.` : "Low sample. Kept out of the ranking."}{" "}
              {country.wrap ? "This country crosses the date line, so the map uses the global composite." : "Admin-1 borders in white."}
            </p>
          </div>
        </>
      }
      panel={
        <div className="dossier">
          <header className="dossier-head">
            <p className="kicker">
              <Link href={`/?y=${year}${baseline != null ? `&b=${baseline}` : ""}${photo ? "&photo=1" : ""}`}>World</Link>
              <span> / {country.iso3}</span>
            </p>
            <h2>{active ? active.name : country.name}</h2>
            <p className="lede">
              {dailyNote
                ? dailyNote
                : photo
                  ? "Photograph mode compares NASA Black Marble, 2012 and 2016. The numbers below stay on the seasonal index."
                  : `Seasonal mean of four nights in ${year}. Ocean floor subtracted, then a threshold of ${world.method.thresholdDn} DN.`}
            </p>
          </header>
          <div className="kpis">
            <div>
              <span>Light sum</span>
              <strong>{formatSum(active ? (active.sum[yi] ?? 0) : sum)}</strong>
              <Delta pct={active ? changePct(active.sum[start] ?? 0, active.sum[yi] ?? 0) : delta} />
            </div>
            <div>
              <span>Lit land</span>
              <strong>{formatKm(active ? (active.lit[yi] ?? 0) : lit)}</strong>
              <em>
                {(() => {
                  const s = litShare(active ? (active.lit[yi] ?? 0) : lit, active ? active.land : country.land);
                  return s == null ? "—" : `${s.toFixed(1)}% of its land`;
                })()}
              </em>
            </div>
            <div>
              <span>{active ? "Mean excess DN" : "Per million people"}</span>
              <strong>
                {active
                  ? formatInt(meanLit(active.sum[yi] ?? 0, active.lit[yi] ?? 0) ?? 0)
                  : pop
                    ? formatInt(perMillion(sum, pop) ?? 0)
                    : "—"}
              </strong>
              <em>{active ? "inside lit pixels" : pop ? `${formatInt(pop)} people` : "no World Bank figure"}</em>
            </div>
          </div>
          <TrendChart
            years={years}
            values={active ? active.sum : country.sum}
            active={year}
          />
          {regions.length === 0 ? (
            <p className="empty">Natural Earth has no first-level regions for {country.name}.</p>
          ) : (
            <>
              <div className="seg" aria-label="Sort regions">
                {sorts.map((item) => (
                  <button key={item.id} type="button" className={sort === item.id ? "on" : ""} onClick={() => setSort(item.id)}>
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Region</th>
                      <th>Light</th>
                      <th>Lit</th>
                      <th>Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const on = r.id === activeId;
                      const pct = changePct(r.sum[start] ?? 0, r.sum[yi] ?? 0);
                      return (
                        <tr
                          key={r.id}
                          className={on ? "on" : ""}
                          onMouseEnter={() => setHover(r.id)}
                          onMouseLeave={() => setHover(null)}
                          onClick={() => choose(selected === r.id ? null : r.id)}
                        >
                          <td>
                            {r.name}
                            {r.low ? <small> low</small> : null}
                          </td>
                          <td>{formatSum(r.sum[yi] ?? 0)}</td>
                          <td>{formatKm(r.lit[yi] ?? 0)}</td>
                          <td>{formatPct(pct)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <section className="movers">
                <h3>Biggest changes {bi >= 0 ? `since ${years[bi]}` : `since ${years[0]}`}</h3>
                <div className="split">
                  <ul>
                    {swings.up.map((row) => (
                      <li key={row.region.id}>
                        <button type="button" onClick={() => choose(row.region.id)}>
                          <b>{row.region.name}</b>
                          <em>{formatSum(row.region.sum[start] ?? 0)} → {formatSum(row.region.sum[yi] ?? 0)}</em>
                        </button>
                        <span className="up">{formatPct(row.pct)}</span>
                      </li>
                    ))}
                  </ul>
                  <ul>
                    {swings.down.map((row) => (
                      <li key={row.region.id}>
                        <button type="button" onClick={() => choose(row.region.id)}>
                          <b>{row.region.name}</b>
                          <em>{formatSum(row.region.sum[start] ?? 0)} → {formatSum(row.region.sum[yi] ?? 0)}</em>
                        </button>
                        <span className="down">{formatPct(row.pct)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            </>
          )}
        </div>
      }
    />
  );
}
