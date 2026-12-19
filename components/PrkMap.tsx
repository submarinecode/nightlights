"use client";

import { useEffect, useRef, useState } from "react";
import { feature as topoFeature } from "topojson-client";
import type { Feature, FeatureCollection, GeoJsonProperties, Geometry } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import { stamp, type PrkIndex } from "@/lib/prk";
import {
  FLAG_LABEL,
  diffColor,
  findHotspots,
  inspectAt,
  loadRaster,
  radianceColor,
  radiusScan,
  scanMetrics,
  type Hotspot,
  type Inspect,
  type PrkRaster,
  type ScanMetrics,
} from "@/lib/prk-scan";

type Geo = Feature<Geometry, GeoJsonProperties> | FeatureCollection<Geometry, GeoJsonProperties>;

export type ScanReport = {
  metrics: ScanMetrics;
  hotspots: Hotspot[];
  lunar: number;
  quality: number;
  tiles: number;
  inspect: Inspect | null;
  radius: ReturnType<typeof radiusScan> | null;
  error: string | null;
  ready: boolean;
};

type View = { zoom: number; cx: number; cy: number };

function colorizePreview(value: number, inside: boolean): [number, number, number, number] {
  if (!inside || value <= 0) return [0, 0, 0, 0];
  if (value < 22) return [32, 26, 20, 36];
  const t = Math.min(1, (value - 22) / 160);
  return [78 + t * 177, 36 + t * 192, 12 + t * 200, 255];
}

function paintRaster(raster: PrkRaster): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = raster.width;
  canvas.height = raster.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(raster.width, raster.height);
  for (let i = 0; i < raster.width * raster.height; i++) {
    const [r, g, b, a] = radianceColor(raster.ntl[i], raster.flags[i]);
    const o = i * 4;
    image.data[o] = r;
    image.data[o + 1] = g;
    image.data[o + 2] = b;
    image.data[o + 3] = a;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function poolLights(raster: PrkRaster, outW: number, outH: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, outW);
  canvas.height = Math.max(1, outH);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    const y0 = Math.floor((y * raster.height) / canvas.height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * raster.height) / canvas.height));
    for (let x = 0; x < canvas.width; x++) {
      const x0 = Math.floor((x * raster.width) / canvas.width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * raster.width) / canvas.width));
      let best = 0;
      let lit = false;
      for (let sy = y0; sy < y1 && sy < raster.height; sy++) {
        for (let sx = x0; sx < x1 && sx < raster.width; sx++) {
          const i = sy * raster.width + sx;
          if (raster.flags[i] !== 1 || !Number.isFinite(raster.ntl[i])) continue;
          if (!lit || raster.ntl[i] > best) {
            best = raster.ntl[i];
            lit = true;
          }
        }
      }
      const [r, g, b, a] = radianceColor(best, lit ? 1 : 0);
      const o = (y * canvas.width + x) * 4;
      image.data[o] = r;
      image.data[o + 1] = g;
      image.data[o + 2] = b;
      image.data[o + 3] = a;
    }
  }
  ctx.putImageData(image, 0, 0);
  // One-pixel spread so a city that is only a few screen pixels wide stays visible at country scale.
  const src = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const out = ctx.createImageData(canvas.width, canvas.height);
  out.data.set(src.data);
  for (let y = 1; y < canvas.height - 1; y++) {
    for (let x = 1; x < canvas.width - 1; x++) {
      const o = (y * canvas.width + x) * 4;
      if (src.data[o + 3] > 180) continue;
      let best = -1;
      let br = 0, bg = 0, bb = 0, ba = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = ((y + dy) * canvas.width + (x + dx)) * 4;
          if (src.data[j + 3] < 180) continue;
          const score = src.data[j] + src.data[j + 1];
          if (score > best) {
            best = score;
            br = src.data[j];
            bg = src.data[j + 1];
            bb = src.data[j + 2];
            ba = src.data[j + 3];
          }
        }
      }
      if (best >= 0) {
        out.data[o] = br;
        out.data[o + 1] = bg;
        out.data[o + 2] = bb;
        out.data[o + 3] = Math.round(ba * 0.72);
      }
    }
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}

function poolDiff(after: PrkRaster, before: PrkRaster, outW: number, outH: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, outW);
  canvas.height = Math.max(1, outH);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    const y0 = Math.floor((y * after.height) / canvas.height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * after.height) / canvas.height));
    for (let x = 0; x < canvas.width; x++) {
      const x0 = Math.floor((x * after.width) / canvas.width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * after.width) / canvas.width));
      let best = 0;
      for (let sy = y0; sy < y1 && sy < after.height; sy++) {
        for (let sx = x0; sx < x1 && sx < after.width; sx++) {
          const i = sy * after.width + sx;
          if (after.flags[i] !== 1 || before.flags[i] !== 1) continue;
          if (!Number.isFinite(after.ntl[i]) || !Number.isFinite(before.ntl[i])) continue;
          const delta = after.ntl[i] - before.ntl[i];
          if (Math.abs(delta) > Math.abs(best)) best = delta;
        }
      }
      const [r, g, b, a] = diffColor(best);
      const o = (y * canvas.width + x) * 4;
      image.data[o] = r;
      image.data[o + 1] = g;
      image.data[o + 2] = b;
      image.data[o + 3] = a;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function paintDiff(after: PrkRaster, before: PrkRaster): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = after.width;
  canvas.height = after.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(after.width, after.height);
  const n = Math.min(after.ntl.length, before.ntl.length);
  for (let i = 0; i < n; i++) {
    if (after.flags[i] !== 1 || before.flags[i] !== 1) continue;
    if (!Number.isFinite(after.ntl[i]) || !Number.isFinite(before.ntl[i])) continue;
    const [r, g, b, a] = diffColor(after.ntl[i] - before.ntl[i]);
    const o = i * 4;
    image.data[o] = r;
    image.data[o + 1] = g;
    image.data[o + 2] = b;
    image.data[o + 3] = a;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function PrkMap({
  index,
  date,
  compare,
  split,
  quality,
  zone,
  focus,
  diff,
  radiusKm,
  onSplit,
  onScan,
  onHotspot,
}: {
  index: PrkIndex;
  date: string | null;
  compare: string | null;
  split: number;
  quality: string | null;
  zone: string;
  focus: { lon: number; lat: number; zoom: number } | null;
  diff: boolean;
  radiusKm: number;
  onSplit: (value: number) => void;
  onScan: (report: ScanReport | null) => void;
  onHotspot: (spot: Hotspot) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [borders, setBorders] = useState<Geo | null>(null);
  const [status, setStatus] = useState("Native raster");
  const view = useRef<View>({ zoom: 1, cx: 0.5, cy: 0.5 });
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; split: boolean } | null>(null);
  const layers = useRef<{
    after: HTMLCanvasElement | null;
    before: HTMLCanvasElement | null;
    diff: HTMLCanvasElement | null;
    raster: PrkRaster | null;
    prior: PrkRaster | null;
    hotspots: Hotspot[];
    preview: boolean;
    poolKey: string;
    poolAfter: HTMLCanvasElement | null;
    poolBefore: HTMLCanvasElement | null;
    poolDiff: HTMLCanvasElement | null;
  }>({
    after: null,
    before: null,
    diff: null,
    raster: null,
    prior: null,
    hotspots: [],
    preview: true,
    poolKey: "",
    poolAfter: null,
    poolBefore: null,
    poolDiff: null,
  });
  const pin = useRef<Inspect | null>(null);
  const hover = useRef<Inspect | null>(null);
  const [readout, setReadout] = useState<Inspect | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  const locateRef = useRef<(clientX: number, clientY: number) => [number, number] | null>(() => null);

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
    if (!focus) {
      view.current = { zoom: 1, cx: 0.5, cy: 0.5 };
    } else {
      const [west, south, east, north] = index.bbox;
      view.current = {
        zoom: focus.zoom,
        cx: (focus.lon - west) / (east - west),
        cy: (north - focus.lat) / (north - south),
      };
    }
    drawRef.current();
  }, [focus, index.bbox]);

  useEffect(() => {
    const node = box.current;
    const el = canvas.current;
    if (!node || !el) return;
    let cancel = false;
    const [west, south, east, north] = index.bbox;

    async function loadPreview(iso: string | null): Promise<HTMLCanvasElement | null> {
      if (!iso) return null;
      const [res, maskRes] = await Promise.all([fetch(`/prk/n/${stamp(iso)}.png`), fetch("/prk/mask.png")]);
      if (!res.ok) return null;
      const bitmap = await createImageBitmap(await res.blob());
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext("2d");
      if (!g) return null;
      g.drawImage(bitmap, 0, 0);
      const frame = g.getImageData(0, 0, c.width, c.height);
      let mask: ImageData | null = null;
      if (maskRes.ok) {
        const mb = await createImageBitmap(await maskRes.blob());
        const mc = document.createElement("canvas");
        mc.width = mb.width;
        mc.height = mb.height;
        const mg = mc.getContext("2d");
        if (mg) {
          mg.drawImage(mb, 0, 0);
          mask = mg.getImageData(0, 0, mc.width, mc.height);
        }
      }
      const out = g.createImageData(frame.width, frame.height);
      for (let p = 0; p < frame.width * frame.height; p++) {
        const inside = !mask || mask.data[p * 4] > 127;
        const [r, gch, b, a] = colorizePreview(frame.data[p * 4], inside);
        out.data[p * 4] = r;
        out.data[p * 4 + 1] = gch;
        out.data[p * 4 + 2] = b;
        out.data[p * 4 + 3] = a;
      }
      g.putImageData(out, 0, 0);
      return c;
    }

    function layout() {
      if (!el || !node) return null;
      const rect = node.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.floor(rect.width * dpr));
      const height = Math.max(1, Math.floor(rect.height * dpr));
      if (el.width !== width) el.width = width;
      if (el.height !== height) el.height = height;
      const frameW = layers.current.raster?.width ?? index.preview.width;
      const frameH = layers.current.raster?.height ?? index.preview.height;
      const aspect = frameW / frameH;
      let dw = el.width;
      let dh = dw / aspect;
      if (dh > el.height) {
        dh = el.height;
        dw = dh * aspect;
      }
      const zoom = view.current.zoom;
      const sw = dw * zoom;
      const sh = dh * zoom;
      const ox = el.width / 2 - view.current.cx * sw;
      const oy = el.height / 2 - view.current.cy * sh;
      return { dpr, dw: sw, dh: sh, ox, oy };
    }

    function draw() {
      if (!el) return;
      const ctx = el.getContext("2d");
      const boxLayout = layout();
      if (!ctx || !boxLayout) return;
      const { dpr, dw, dh, ox, oy } = boxLayout;
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.fillStyle = "#08090b";
      ctx.fillRect(0, 0, el.width, el.height);
      const raster = layers.current.raster;
      const sourceW = raster?.width ?? layers.current.after?.width ?? 0;
      const minify = !!raster && dw < sourceW * 1.05;
      let after = layers.current.after;
      let before = layers.current.before;
      let diffLayer = layers.current.diff;
      if (minify && raster) {
        const key = `${Math.round(dw)}x${Math.round(dh)}`;
        if (layers.current.poolKey !== key) {
          layers.current.poolKey = key;
          layers.current.poolAfter = poolLights(raster, Math.round(dw), Math.round(dh));
          layers.current.poolBefore = layers.current.prior
            ? poolLights(layers.current.prior, Math.round(dw), Math.round(dh))
            : null;
          layers.current.poolDiff = layers.current.prior
            ? poolDiff(raster, layers.current.prior, Math.round(dw), Math.round(dh))
            : null;
        }
        after = layers.current.poolAfter;
        before = layers.current.poolBefore;
        diffLayer = layers.current.poolDiff;
      }
      // Native pixels stay nearest-neighbor once the view is at or past 500 m.
      ctx.imageSmoothingEnabled = layers.current.preview;
      ctx.imageSmoothingQuality = "high";
      if (diff && diffLayer) {
        if (after) {
          ctx.globalAlpha = 0.55;
          ctx.drawImage(after, ox, oy, dw, dh);
          ctx.globalAlpha = 1;
        }
        ctx.drawImage(diffLayer, ox, oy, dw, dh);
      } else if (after && before && compare && compare !== date) {
        ctx.drawImage(before, ox, oy, dw, dh);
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
          geom.type === "Polygon" ? geom.coordinates : geom.type === "MultiPolygon" ? geom.coordinates.flat() : [];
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
        ctx.strokeStyle = "rgba(255,255,255,0.88)";
        ctx.lineWidth = Math.max(1, 1.05 * dpr);
        for (const feat of feats) drawGeom(feat.geometry);
        const selected = feats.find((feat) => feat.properties?.id === zone);
        if (selected) {
          ctx.strokeStyle = "rgba(255, 214, 166, 0.98)";
          ctx.lineWidth = 2.2 * dpr;
          drawGeom(selected.geometry);
        }
        if (view.current.zoom < 3.2 && el.width > 700) {
          ctx.fillStyle = "rgba(236,231,223,0.72)";
          ctx.font = `${11 * dpr}px sans-serif`;
          for (const feat of feats) {
            const name = String(feat.properties?.name ?? "");
            const id = String(feat.properties?.id ?? "");
            const prov = index.provinces.find((p) => p.id === id);
            if (!name && !prov) continue;
            const label = prov?.name ?? name;
            // Label from the first ring's average, only when zoomed out enough to read.
            const geom = feat.geometry;
            const ring =
              geom.type === "Polygon"
                ? geom.coordinates[0]
                : geom.type === "MultiPolygon"
                  ? geom.coordinates[0]?.[0]
                  : null;
            if (!ring?.length) continue;
            let sx = 0;
            let sy = 0;
            for (const [lon, lat] of ring) {
              sx += lon;
              sy += lat;
            }
            const [x, y] = project(sx / ring.length, sy / ring.length);
            if (x > 8 && y > 8 && x < el.width - 8 && y < el.height - 8) ctx.fillText(label, x, y);
          }
        }
      }
      if (view.current.zoom >= 2.2) {
        ctx.font = `${11 * dpr}px sans-serif`;
        ctx.fillStyle = "rgba(255, 236, 210, 0.92)";
        for (const city of index.cities) {
          const [x, y] = project(city.lon, city.lat);
          ctx.beginPath();
          ctx.arc(x, y, 2.2 * dpr, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillText(city.name, x + 5 * dpr, y - 4 * dpr);
        }
      }
      for (const spot of layers.current.hotspots.slice(0, 18)) {
        const [x, y] = project(spot.lon, spot.lat);
        ctx.strokeStyle = "rgba(255, 214, 166, 0.8)";
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2);
        ctx.stroke();
      }
      const mark = pin.current ?? hover.current;
      if (mark) {
        const [x, y] = project(mark.lon, mark.lat);
        ctx.strokeStyle = "rgba(180, 220, 255, 0.95)";
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.arc(x, y, 7 * dpr, 0, Math.PI * 2);
        ctx.stroke();
        if (radiusKm > 0) {
          const kmPerDeg = 111.32;
          const rx = (radiusKm / (kmPerDeg * Math.cos((mark.lat * Math.PI) / 180))) * (dw / (east - west));
          const ry = (radiusKm / kmPerDeg) * (dh / (north - south));
          ctx.beginPath();
          ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    drawRef.current = draw;

    function publish(error: string | null, ready: boolean) {
      const raster = layers.current.raster;
      if (!raster) {
        scanRef.current(error ? { metrics: emptyMetrics(), hotspots: [], lunar: Number.NaN, quality: 4, tiles: 0, inspect: pin.current, radius: null, error, ready } : null);
        return;
      }
      const metrics = scanMetrics(raster, index.threshold);
      const hotspots = findHotspots(raster, index.cities, layers.current.prior, index.threshold);
      layers.current.hotspots = hotspots;
      const mark = pin.current;
      scanRef.current({
        metrics,
        hotspots,
        lunar: raster.lunar,
        quality: raster.quality,
        tiles: raster.tiles,
        inspect: mark,
        radius: mark && radiusKm > 0 ? radiusScan(raster, mark.lon, mark.lat, radiusKm, layers.current.prior) : null,
        error,
        ready,
      });
    }

    async function run() {
      pin.current = null;
      hover.current = null;
      layers.current = {
        after: null,
        before: null,
        diff: null,
        raster: null,
        prior: null,
        hotspots: [],
        preview: true,
        poolKey: "",
        poolAfter: null,
        poolBefore: null,
        poolDiff: null,
      };
      setStatus(quality === "missing" ? "No preview for this night" : "Loading preview");
      const [preview, priorPreview] = await Promise.all([
        quality === "missing" ? Promise.resolve(null) : loadPreview(date),
        compare && compare !== date ? loadPreview(compare) : Promise.resolve(null),
      ]);
      if (cancel) return;
      layers.current.after = preview;
      layers.current.before = priorPreview;
      draw();
      if (!date || quality === "missing") {
        setStatus(quality === "missing" ? "Missing night · native raster not requested" : "");
        scanRef.current(null);
        return;
      }
      setStatus("Fetching native 500 m raster");
      try {
        const raster = await loadRaster(stamp(date));
        if (cancel) return;
        let prior: PrkRaster | null = null;
        if (compare && compare !== date) {
          try {
            prior = await loadRaster(stamp(compare));
          } catch {
            prior = null;
          }
        }
        if (cancel) return;
        layers.current.raster = raster;
        layers.current.prior = prior;
        layers.current.after = paintRaster(raster);
        layers.current.before = prior ? paintRaster(prior) : null;
        layers.current.diff = prior ? paintDiff(raster, prior) : null;
        layers.current.preview = false;
        setStatus(raster.tiles < 4 ? `Native raster · ${raster.tiles} of 4 tiles in the archive` : "");
        publish(null, true);
        draw();
      } catch (err) {
        if (cancel) return;
        const message = err instanceof Error ? err.message : "native raster unavailable";
        setStatus(`Preview only · ${message}`);
        publish(message, false);
        draw();
      }
    }

    run();
    const observer = new ResizeObserver(() => draw());
    observer.observe(node);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const ll = locateRef.current(e.clientX, e.clientY);
      const next = Math.min(16, Math.max(1, view.current.zoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
      if (ll) {
        const [west, , east, north] = index.bbox;
        const south = index.bbox[1];
        view.current.cx = (ll[0] - west) / (east - west);
        view.current.cy = (north - ll[1]) / (north - south);
      }
      view.current.zoom = next;
      if (next === 1) {
        view.current.cx = 0.5;
        view.current.cy = 0.5;
      }
      draw();
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      cancel = true;
      observer.disconnect();
      node.removeEventListener("wheel", onWheel);
    };
  }, [borders, compare, date, diff, index, quality, radiusKm, split, zone]);

  function clientToLonLat(clientX: number, clientY: number): [number, number] | null {
    return locateRef.current(clientX, clientY);
  }

  function locate(clientX: number, clientY: number): [number, number] | null {
    const node = box.current;
    const el = canvas.current;
    if (!node || !el) return null;
    const rect = node.getBoundingClientRect();
    const dprX = el.width / rect.width;
    const dprY = el.height / rect.height;
    const x = (clientX - rect.left) * dprX;
    const y = (clientY - rect.top) * dprY;
    const frameW = layers.current.raster?.width ?? index.preview.width;
    const frameH = layers.current.raster?.height ?? index.preview.height;
    const aspect = frameW / frameH;
    let dw = el.width;
    let dh = dw / aspect;
    if (dh > el.height) {
      dh = el.height;
      dw = dh * aspect;
    }
    const sw = dw * view.current.zoom;
    const sh = dh * view.current.zoom;
    const ox = el.width / 2 - view.current.cx * sw;
    const oy = el.height / 2 - view.current.cy * sh;
    const u = (x - ox) / sw;
    const v = (y - oy) / sh;
    if (u < 0 || v < 0 || u > 1 || v > 1) return null;
    const [west, south, east, north] = index.bbox;
    const lon = west + u * (east - west);
    const lat = north - v * (north - south);
    if (lon < west || lon > east || lat < south || lat > north) return null;
    return [lon, lat];
  }
  locateRef.current = locate;

  function refreshInspect(lon: number, lat: number, pinned: boolean) {
    const raster = layers.current.raster;
    if (!raster) return;
    const hit = inspectAt(raster, lon, lat, layers.current.prior);
    if (pinned) pin.current = hit;
    else hover.current = hit;
    setReadout(hit);
    drawRef.current();
  }

  return (
    <div
      className="prk-map"
      ref={box}
      onPointerDown={(e) => {
        const node = box.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        const nearSplit =
          !!compare && compare !== date && !diff && Math.abs((e.clientX - rect.left) / rect.width - split) < 0.03;
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          cx: view.current.cx,
          cy: view.current.cy,
          split: nearSplit,
        };
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current) {
          const moved = Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.y);
          if (drag.current.split) {
            const node = box.current;
            if (!node) return;
            const rect = node.getBoundingClientRect();
            onSplit(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)));
            return;
          }
          if (moved > 3 && view.current.zoom > 1) {
            const node = box.current;
            const el = canvas.current;
            if (!node || !el) return;
            const rect = node.getBoundingClientRect();
            const dx = ((e.clientX - drag.current.x) / rect.width) * (el.width / Math.max(1, el.width));
            view.current.cx = drag.current.cx - (e.clientX - drag.current.x) / rect.width / view.current.zoom;
            view.current.cy = drag.current.cy - (e.clientY - drag.current.y) / rect.height / view.current.zoom;
            void dx;
            drawRef.current();
          }
          return;
        }
        const ll = clientToLonLat(e.clientX, e.clientY);
        if (ll) refreshInspect(ll[0], ll[1], false);
      }}
      onPointerUp={(e) => {
        const start = drag.current;
        drag.current = null;
        if (!start) return;
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
        const ll = clientToLonLat(e.clientX, e.clientY);
        if (!ll) return;
        const spot = layers.current.hotspots.find((item) => {
          const d = Math.hypot((item.lon - ll[0]) * Math.cos((ll[1] * Math.PI) / 180), item.lat - ll[1]) * 111.32;
          return d < 2.5;
        });
        if (spot) onHotspot(spot);
        refreshInspect(ll[0], ll[1], true);
        const raster = layers.current.raster;
        if (raster) {
          const mark = pin.current;
          scanRef.current({
            metrics: scanMetrics(raster, index.threshold),
            hotspots: layers.current.hotspots,
            lunar: raster.lunar,
            quality: raster.quality,
            tiles: raster.tiles,
            inspect: mark,
            radius: mark && radiusKm > 0 ? radiusScan(raster, mark.lon, mark.lat, radiusKm, layers.current.prior) : null,
            error: null,
            ready: true,
          });
        }
      }}
      onPointerLeave={() => {
        hover.current = null;
        setReadout(pin.current);
        drawRef.current();
      }}
      onDoubleClick={() => {
        view.current = { zoom: 1, cx: 0.5, cy: 0.5 };
        drawRef.current();
      }}
    >
      <canvas ref={canvas} />
      {quality && quality !== "clear" && <p className="prk-flag">{quality} · not scored</p>}
      {compare && compare !== date && <p className="prk-compare">{diff ? "diff" : "before"} {compare}</p>}
      {status && <p className="prk-status">{status}</p>}
      {readout && (
        <p className="prk-inspect">
          {readout.lon.toFixed(3)}°, {readout.lat.toFixed(3)}° ·{" "}
          {readout.radiance == null ? "no retrieval" : `${readout.radiance.toFixed(2)} nW/cm²/sr`} ·{" "}
          {FLAG_LABEL[readout.flag] ?? "unknown"}
          {readout.delta != null ? ` · Δ ${readout.delta > 0 ? "+" : ""}${readout.delta.toFixed(2)}` : ""}
        </p>
      )}
    </div>
  );
}

function emptyMetrics(): ScanMetrics {
  return {
    observed: 0,
    litPixels: 0,
    litKm2: 0,
    peak: 0,
    integrated: 0,
    coreShare: 0,
    concentration: 0,
    faintShare: 0,
    cloudShare: 0,
    snowShare: 0,
    poorShare: 0,
  };
}
