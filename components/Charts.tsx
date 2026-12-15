"use client";

import { useId, useState } from "react";
import { formatPct, formatSum } from "@/lib/stats";

export function Delta({ pct }: { pct: number | null }) {
  if (pct == null || !Number.isFinite(pct)) return <span className="delta flat">—</span>;
  const up = pct > 0.05;
  const down = pct < -0.05;
  return <span className={up ? "delta up" : down ? "delta down" : "delta flat"}>{formatPct(pct)}</span>;
}

export function Spark({ values, width = 72, height = 18 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * (width - 2) + 1;
      const y = height - 2 - ((v - min) / span) * (height - 4);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <path d={d} />
    </svg>
  );
}

export function TrendChart({
  years,
  values,
  active,
  format = formatSum,
}: {
  years: number[];
  values: (number | null)[];
  active?: number;
  format?: (n: number) => string;
}) {
  const gid = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);
  const w = 640;
  const h = 168;
  const pad = { l: 8, r: 8, t: 16, b: 22 };
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (nums.length < 2) {
    return <p className="chart-empty">Not enough years to draw a trend.</p>;
  }
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const innerW = w - pad.l - pad.r;
  const innerH = h - pad.t - pad.b;
  const xAt = (i: number) => pad.l + (i / Math.max(years.length - 1, 1)) * innerW;
  const yAt = (v: number) => pad.t + (1 - (v - min) / span) * innerH;
  const pts: [number, number][] = [];
  values.forEach((v, i) => {
    if (v != null && Number.isFinite(v)) pts.push([xAt(i), yAt(v)]);
  });
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)} ${(pad.t + innerH).toFixed(1)} L${pts[0][0].toFixed(1)} ${(pad.t + innerH).toFixed(1)} Z`;
  const hi = hover != null ? hover : years.indexOf(active ?? -1);

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label="Light sum by year"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const x = ((e.clientX - rect.left) / rect.width) * w;
          let best = 0;
          let dist = Infinity;
          years.forEach((_, i) => {
            const d = Math.abs(xAt(i) - x);
            if (d < dist) {
              dist = d;
              best = i;
            }
          });
          setHover(best);
        }}
      >
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e7a15a" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#e7a15a" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={pad.l} x2={w - pad.r} y1={pad.t + innerH * g} y2={pad.t + innerH * g} className="grid" />
        ))}
        <path d={area} fill={`url(#${gid})`} />
        <path d={line} className="series" />
        {years.map((year, i) => (
          <text key={year} x={xAt(i)} y={h - 6} textAnchor="middle" className={i === hi ? "tick on" : "tick"}>
            {String(year).slice(2)}
          </text>
        ))}
        {hi >= 0 && values[hi] != null && (
          <g>
            <line x1={xAt(hi)} x2={xAt(hi)} y1={pad.t} y2={pad.t + innerH} className="hair" />
            <circle cx={xAt(hi)} cy={yAt(values[hi] as number)} r="3.5" className="dot" />
          </g>
        )}
      </svg>
      {hi >= 0 && values[hi] != null && (
        <p className="chart-read">
          <span>{years[hi]}</span>
          <strong>{format(values[hi] as number)}</strong>
        </p>
      )}
    </div>
  );
}
