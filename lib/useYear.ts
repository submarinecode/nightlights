"use client";

import { useEffect, useState } from "react";

export function useYearState(
  years: number[],
  initialYear: number,
  initialBaseline: number | null,
  initialPhoto: boolean,
) {
  const latest = years[years.length - 1];
  const [year, setYear] = useState(years.includes(initialYear) ? initialYear : latest);
  const [baseline, setBaseline] = useState<number | null>(
    initialBaseline != null && years.includes(initialBaseline) && initialBaseline !== initialYear
      ? initialBaseline
      : null,
  );
  const [playing, setPlaying] = useState(false);
  const [photo, setPhoto] = useState(initialPhoto);

  useEffect(() => {
    if (!playing || photo) return;
    const id = window.setInterval(() => {
      setYear((current) => {
        const i = years.indexOf(current);
        if (i < 0 || i >= years.length - 1) {
          setPlaying(false);
          return current;
        }
        return years[i + 1];
      });
    }, 1100);
    return () => window.clearInterval(id);
  }, [playing, photo, years]);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("y", String(year));
    if (baseline != null) url.searchParams.set("b", String(baseline));
    else url.searchParams.delete("b");
    if (photo) url.searchParams.set("photo", "1");
    else url.searchParams.delete("photo");
    const next = `${url.pathname}${url.search}`;
    const now = `${window.location.pathname}${window.location.search}`;
    if (next !== now) window.history.replaceState(null, "", next);
  }, [year, baseline, photo]);

  function togglePhoto() {
    setPhoto((on) => {
      const next = !on;
      if (next) {
        if (years.includes(2016)) setYear(2016);
        if (years.includes(2012)) setBaseline(2012);
        setPlaying(false);
      }
      return next;
    });
  }

  return {
    year,
    setYear,
    baseline,
    setBaseline,
    playing,
    setPlaying,
    photo,
    togglePhoto,
    compare: baseline != null,
  };
}
