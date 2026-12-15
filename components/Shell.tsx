"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CountrySeries } from "@/lib/types";
import { Spark } from "./Charts";

export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <circle cx="16" cy="16" r="9" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="16" cy="16" r="2.5" className="pupil" />
      <path d="M3.5 16h5.2M23.3 16H28.5" className="flare" />
    </svg>
  );
}

export function Shell({
  countries,
  years,
  year,
  baseline,
  playing,
  photo,
  onYear,
  onBaseline,
  onTogglePlay,
  onTogglePhoto,
  stage,
  panel,
  showPhoto = true,
  bindKeys = true,
  foot = "Seasonal mean of NASA GIBS gap-filled VIIRS DNB · Natural Earth borders · World Bank population",
  hint = "← → year · space play · esc pause · shift-click a year to compare",
}: {
  countries: CountrySeries[];
  years: number[];
  year: number;
  baseline: number | null;
  playing: boolean;
  photo: boolean;
  onYear: (year: number) => void;
  onBaseline: (year: number | null) => void;
  onTogglePlay: () => void;
  onTogglePhoto: () => void;
  stage: ReactNode;
  panel: ReactNode;
  showPhoto?: boolean;
  bindKeys?: boolean;
  foot?: string;
  hint?: string;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    return countries
      .filter((c) => c.name.toLowerCase().includes(needle) || c.iso3.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [q, countries]);

  useEffect(() => {
    setCursor(0);
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA";
      if (e.key === "/" && !typing) {
        e.preventDefault();
        inputRef.current?.focus();
        return;
      }
      if (!bindKeys || typing) return;
      if (e.key === " " && (tag === "BUTTON" || tag === "A")) return;
      if (e.key === "ArrowRight") {
        const i = years.indexOf(year);
        if (i >= 0 && i < years.length - 1) onYear(years[i + 1]);
      } else if (e.key === "ArrowLeft") {
        const i = years.indexOf(year);
        if (i > 0) onYear(years[i - 1]);
      } else if (e.key === " ") {
        e.preventDefault();
        onTogglePlay();
      } else if (e.key === "Escape" && playing) {
        e.preventDefault();
        onTogglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bindKeys, playing, year, years, onYear, onTogglePlay]);

  function go(iso3: string) {
    setOpen(false);
    setQ("");
    router.push(`/country/${iso3}?y=${year}${baseline != null ? `&b=${baseline}` : ""}${photo ? "&photo=1" : ""}`);
  }

  return (
    <div className="shell">
      <header className="top">
        <Link
          href={`/?y=${year}${baseline != null ? `&b=${baseline}` : ""}${photo ? "&photo=1" : ""}`}
          className="brand"
        >
          <Mark />
          <span className="word">
            <em>Night</em>Eye
          </span>
        </Link>
        <div className="search">
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={open && results.length > 0}
            aria-controls="country-results"
            aria-autocomplete="list"
            placeholder="Search any country"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => window.setTimeout(() => setOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(c - 1, 0));
              } else if (e.key === "Enter" && results[cursor]) {
                e.preventDefault();
                go(results[cursor].iso3);
              } else if (e.key === "Escape") {
                setOpen(false);
                inputRef.current?.blur();
              }
            }}
          />
          {open && results.length > 0 && (
            <ul id="country-results" role="listbox" className="results">
              {results.map((c, i) => (
                <li key={c.iso3} role="option" aria-selected={i === cursor}>
                  <button type="button" className={i === cursor ? "on" : ""} onMouseDown={() => go(c.iso3)}>
                    <span>
                      <strong>{c.name}</strong>
                      <small>
                        {c.iso3} · {c.continent || "—"}
                      </small>
                    </span>
                    <Spark values={c.sum} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <nav className="top-nav">
          {showPhoto && (
            <button type="button" className={photo ? "text on" : "text"} onClick={onTogglePhoto}>
              NASA 2012 · 2016
            </button>
          )}
          <Link href="/country/PRK">North Korea</Link>
          <Link href="/method">Method</Link>
        </nav>
      </header>

      <aside className={photo ? "rail locked" : "rail"} aria-label="Years">
        <ol>
          {years.map((y) => {
            const on = y === year;
            const base = y === baseline;
            return (
              <li key={y}>
                <button
                  type="button"
                  className={on ? "year on" : base ? "year base" : "year"}
                  aria-pressed={on}
                  onClick={(e) => {
                    if (e.shiftKey) onBaseline(y === baseline ? null : y);
                    else onYear(y);
                  }}
                >
                  {y}
                </button>
              </li>
            );
          })}
        </ol>
        <button type="button" className="play" onClick={onTogglePlay} aria-pressed={playing} disabled={photo}>
          {playing ? "Pause" : "Play"}
        </button>
      </aside>

      <main className="stage">{stage}</main>
      <aside className="panel">{panel}</aside>
      <footer className="foot">
        <p>{foot}</p>
        <p className="keys">{hint}</p>
      </footer>
    </div>
  );
}
