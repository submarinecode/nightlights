"use client";

import { useEffect, useRef, useState } from "react";
import { feature as topoFeature } from "topojson-client";
import type { FeatureCollection } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";

function source(year: number, photo: boolean) {
  if (photo) return `/textures/nasa/${year}.jpg`;
  return `/textures/globe/${year}.jpg`;
}

export default function WorldSwipe({
  before,
  after,
  photo,
}: {
  before: number;
  after: number;
  photo: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLCanvasElement>(null);
  const lineRef = useRef<HTMLCanvasElement>(null);
  const [swipe, setSwipe] = useState(0.5);
  const drag = useRef(false);

  useEffect(() => {
    let cancel = false;
    let obs: ResizeObserver | null = null;
    const backImg = new Image();
    const frontImg = new Image();
    backImg.src = source(before, photo);
    frontImg.src = source(after, photo);
    Promise.all([
      backImg.decode().catch(() => undefined),
      frontImg.decode().catch(() => undefined),
      fetch("/topo/countries.topojson").then((r) => r.json() as Promise<Topology>),
    ]).then(([, , topo]) => {
      if (cancel) return;
      const fc = topoFeature(topo, topo.objects.countries as GeometryCollection) as unknown as FeatureCollection;
      const draw = () => {
        const wrap = wrapRef.current;
        const back = backRef.current;
        const front = frontRef.current;
        const line = lineRef.current;
        if (!wrap || !back || !front || !line) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const w = Math.max(320, Math.round(wrap.clientWidth * dpr));
        const h = Math.max(200, Math.round(wrap.clientHeight * dpr));
        for (const canvas of [back, front, line]) {
          canvas.width = w;
          canvas.height = h;
        }
        const paint = (canvas: HTMLCanvasElement, img: HTMLImageElement) => {
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          ctx.fillStyle = "#08090b";
          ctx.fillRect(0, 0, w, h);
          if (img.naturalWidth) ctx.drawImage(img, 0, 0, w, h);
        };
        paint(back, backImg);
        paint(front, frontImg);
        const ctx = line.getContext("2d");
        if (!ctx) return;
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (const feat of fc.features) {
          const geom = feat.geometry;
          if (!geom) continue;
          const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
          for (const poly of polys) {
            for (const ring of poly) {
              let open = false;
              let prev: { lon: number; x: number; y: number } | null = null;
              for (const [lon, lat] of ring) {
                const x = ((lon + 180) / 360) * w;
                const y = ((90 - lat) / 180) * h;
                if (prev && (Math.abs(lon - prev.lon) > 6 || Math.hypot(x - prev.x, y - prev.y) > 80)) open = false;
                if (!open) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
                open = true;
                prev = { lon, x, y };
              }
            }
          }
        }
        ctx.stroke();
      };
      draw();
      obs = new ResizeObserver(draw);
      if (wrapRef.current) obs.observe(wrapRef.current);
    });
    return () => {
      cancel = true;
      obs?.disconnect();
    };
  }, [before, after, photo]);

  return (
    <div
      ref={wrapRef}
      className="map swipe-map"
      onPointerMove={(e) => {
        if (!drag.current || !wrapRef.current) return;
        const rect = wrapRef.current.getBoundingClientRect();
        setSwipe(Math.min(0.96, Math.max(0.04, (e.clientX - rect.left) / rect.width)));
      }}
      onPointerUp={() => {
        drag.current = false;
      }}
      onPointerLeave={() => {
        drag.current = false;
      }}
    >
      <canvas ref={backRef} className="layer" />
      <canvas ref={frontRef} className="layer" style={{ clipPath: `inset(0 0 0 ${swipe * 100}%)` }} />
      <canvas ref={lineRef} className="layer lines" aria-hidden />
      <div
        className="swipe"
        style={{ left: `${swipe * 100}%` }}
        onPointerDown={(e) => {
          drag.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
      >
        <span>
          {before} · {after}
        </span>
      </div>
    </div>
  );
}
