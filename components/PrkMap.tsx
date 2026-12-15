"use client";

import { useEffect, useRef, useState } from "react";
import { feature as topoFeature } from "topojson-client";
import type { Feature, FeatureCollection, GeoJsonProperties, Geometry } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import { stamp, type PrkIndex } from "@/lib/prk";

type Geo = Feature<Geometry, GeoJsonProperties> | FeatureCollection<Geometry, GeoJsonProperties>;

function colorize(value: number, inside: boolean): [number, number, number, number] {
  if (!inside || value <= 0) return [0, 0, 0, 0];
  // Values under ~20 are the dark-land floor, far below the 2 nW scoring threshold.
  if (value < 22) return [32, 26, 20, 36];
  const t = Math.min(1, (value - 22) / 160);
  return [78 + t * 177, 36 + t * 192, 12 + t * 200, 255];
}

export function PrkMap({
  index,
  date,
  compare,
  split,
  quality,
  zone,
  onSplit,
}: {
  index: PrkIndex;
  date: string | null;
  compare: string | null;
  split: number;
  quality: string | null;
  zone: string;
  onSplit: (value: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [borders, setBorders] = useState<Geo | null>(null);
  const drag = useRef(false);

  useEffect(() => {
    let cancel = false;
    fetch("/topo/admin1/PRK.json")
      .then((res) => res.json())
      .then((topo: Topology) => {
        if (cancel) return;
        const regions = (topo.objects.regions ?? Object.values(topo.objects)[0]) as GeometryCollection;
        setBorders(topoFeature(topo, regions) as Geo);
      })
      .catch(() => setBorders(null));
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    const node = box.current;
    const el = canvas.current;
    if (!node || !el) return;
    let cancel = false;
    const [west, south, east, north] = index.bbox;

    async function load(iso: string | null): Promise<ImageData | null> {
      if (!iso) return null;
      const res = await fetch(`/api/prk/night/${stamp(iso)}`);
      if (!res.ok) return null;
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext("2d");
      if (!g) return null;
      g.drawImage(bitmap, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    }

    async function draw() {
      const maskRes = await fetch("/prk/mask.png");
      const [night, before, maskBlob] = await Promise.all([
        quality === "missing" ? Promise.resolve(null) : load(date),
        compare && compare !== date ? load(compare) : Promise.resolve(null),
        maskRes.ok ? maskRes.blob() : Promise.resolve(null),
      ]);
      if (cancel) return;
      let mask: ImageData | null = null;
      if (maskBlob) {
        const bitmap = await createImageBitmap(maskBlob);
        const c = document.createElement("canvas");
        c.width = bitmap.width;
        c.height = bitmap.height;
        const g = c.getContext("2d");
        if (g) {
          g.drawImage(bitmap, 0, 0);
          mask = g.getImageData(0, 0, c.width, c.height);
        }
      }
      if (cancel || !el || !node) return;
      const rect = node.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.max(1, Math.floor(rect.width * dpr));
      el.height = Math.max(1, Math.floor(rect.height * dpr));
      const ctx = el.getContext("2d");
      if (!ctx) return;
      const frameW = night?.width ?? index.preview.width;
      const frameH = night?.height ?? index.preview.height;
      const aspect = frameW / frameH;
      let dw = el.width;
      let dh = dw / aspect;
      if (dh > el.height) {
        dh = el.height;
        dw = dh * aspect;
      }
      const ox = (el.width - dw) / 2;
      const oy = (el.height - dh) / 2;

      const paint = (frame: ImageData) => {
        const out = ctx.createImageData(frame.width, frame.height);
        for (let p = 0; p < frame.width * frame.height; p++) {
          const v = frame.data[p * 4];
          const inside = !mask || mask.data[p * 4] > 127;
          const [r, g, b, a] = colorize(v, inside);
          out.data[p * 4] = r;
          out.data[p * 4 + 1] = g;
          out.data[p * 4 + 2] = b;
          out.data[p * 4 + 3] = a;
        }
        const c = document.createElement("canvas");
        c.width = frame.width;
        c.height = frame.height;
        c.getContext("2d")?.putImageData(out, 0, 0);
        return c;
      };

      const after = night ? paint(night) : null;
      const prior = before && compare !== date ? paint(before) : null;
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.imageSmoothingEnabled = true;
      if (after && prior) {
        ctx.drawImage(prior, ox, oy, dw, dh);
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox + dw * split, oy, dw, dh);
        ctx.clip();
        ctx.drawImage(after, ox, oy, dw, dh);
        ctx.restore();
        ctx.fillStyle = "rgba(236,231,223,0.85)";
        ctx.fillRect(ox + dw * split - 0.5 * dpr, oy, dpr, dh);
      } else if (after) {
        ctx.drawImage(after, ox, oy, dw, dh);
      }

      const project = (lon: number, lat: number): [number, number] => [
        ox + ((lon - west) / (east - west)) * dw,
        oy + ((north - lat) / (north - south)) * dh,
      ];
      const drawGeom = (geom: Geometry) => {
        const rings =
          geom.type === "Polygon"
            ? geom.coordinates
            : geom.type === "MultiPolygon"
              ? geom.coordinates.flat()
              : [];
        for (const ring of rings) {
          ctx.beginPath();
          ring.forEach(([lon, lat], i) => {
            const [x, y] = project(lon, lat);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          ctx.stroke();
        }
      };
      if (borders) {
        const feats = borders.type === "FeatureCollection" ? borders.features : [borders];
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(236,231,223,0.72)";
        ctx.lineWidth = 1.15 * dpr;
        for (const feat of feats) drawGeom(feat.geometry);
        const selected = feats.find((feat) => feat.properties?.id === zone);
        if (selected) {
          ctx.strokeStyle = "rgba(255, 214, 166, 0.95)";
          ctx.lineWidth = 2.4 * dpr;
          drawGeom(selected.geometry);
        }
      }
    }

    draw();
    const observer = new ResizeObserver(() => draw());
    observer.observe(node);
    return () => {
      cancel = true;
      observer.disconnect();
    };
  }, [borders, compare, date, index.bbox, index.preview.height, index.preview.width, quality, split, zone]);

  function pointerSplit(clientX: number) {
    const node = box.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onSplit(x);
  }

  return (
    <div
      className="prk-map"
      ref={box}
      onPointerDown={(e) => {
        if (!compare) return;
        drag.current = true;
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        pointerSplit(e.clientX);
      }}
      onPointerMove={(e) => {
        if (drag.current) pointerSplit(e.clientX);
      }}
      onPointerUp={() => {
        drag.current = false;
      }}
    >
      <canvas ref={canvas} />
      {quality && quality !== "clear" && <p className="prk-flag">{quality} · not scored</p>}
      {compare && compare !== date && <p className="prk-compare">before {compare}</p>}
    </div>
  );
}
