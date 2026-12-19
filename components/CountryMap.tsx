"use client";

import { useEffect, useRef, useState } from "react";
import {
  geoAlbersUsa,
  geoArea,
  geoConicEqualArea,
  geoContains,
  geoCentroid,
  geoPath,
  type GeoProjection,
} from "d3-geo";
import { feature as topoFeature } from "topojson-client";
import type { Feature, FeatureCollection } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import { loadGlobeTexture, loadGradedComposite, loadMarble } from "@/lib/imagery";
import type { CountrySeries, Grade, RegionSeries } from "@/lib/types";

type Sample = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  frame: [number, number, number, number];
};

// A clockwise speck is the complement of a tiny island. d3 then fits and fills the
// rest of the planet: India's outline becomes a fan, and Florida's highlight fills the map.
function orientFeature(feature: Feature): Feature {
  const geom = feature.geometry;
  if (!geom || (geom.type !== "Polygon" && geom.type !== "MultiPolygon")) return feature;
  const hemispheres = 2 * Math.PI;
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  let changed = false;
  const fixed = polys.map((poly) => {
    if (geoArea({ type: "Polygon", coordinates: poly }) <= hemispheres) return poly;
    changed = true;
    return poly.map((ring, index) => (index === 0 ? [...ring].reverse() : ring));
  });
  if (!changed) return feature;
  return {
    ...feature,
    geometry:
      geom.type === "Polygon"
        ? { type: "Polygon", coordinates: fixed[0] }
        : { type: "MultiPolygon", coordinates: fixed },
  };
}

function projectFeature(iso3: string, feature: Feature, w: number, h: number): GeoProjection {
  const pad = 20;
  if (iso3 === "USA") {
    const proj = geoAlbersUsa();
    proj.fitExtent(
      [
        [pad, pad],
        [w - pad, h - pad],
      ],
      feature,
    );
    return proj;
  }
  const [lon, lat] = geoCentroid(feature);
  const proj = geoConicEqualArea()
    .rotate([-lon, 0])
    .parallels([Math.max(-60, lat - 12), Math.min(70, lat + 12)]);
  proj.fitExtent(
    [
      [pad, pad],
      [w - pad, h - pad],
    ],
    feature,
  );
  return proj;
}

function addRings(path: Path2D, feature: Feature, proj: GeoProjection) {
  const geom = feature.geometry;
  if (!geom) return;
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
  for (const poly of polys) {
    for (const ring of poly) {
      let open = false;
      let prev: [number, number] | null = null;
      for (const coord of ring) {
        const pt = proj(coord as [number, number]);
        if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
          open = false;
          prev = null;
          continue;
        }
        if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 80) {
          open = false;
        }
        if (!open) path.moveTo(pt[0], pt[1]);
        else path.lineTo(pt[0], pt[1]);
        open = true;
        prev = [pt[0], pt[1]];
      }
      path.closePath();
    }
  }
}

function bilinear(sample: Sample, lon: number, lat: number): [number, number, number, number] | null {
  const [west, south, east, north] = sample.frame;
  if (lon < west || lon > east || lat < south || lat > north) return null;
  const x = ((lon - west) / (east - west)) * (sample.width - 1);
  const y = ((north - lat) / (north - south)) * (sample.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, sample.width - 1);
  const y1 = Math.min(y0 + 1, sample.height - 1);
  if (x0 < 0 || y0 < 0) return null;
  const tx = x - x0;
  const ty = y - y0;
  const at = (px: number, py: number) => {
    const i = (py * sample.width + px) * 4;
    return [sample.data[i], sample.data[i + 1], sample.data[i + 2], sample.data[i + 3]] as const;
  };
  const a = at(x0, y0);
  const b = at(x1, y0);
  const c = at(x0, y1);
  const d = at(x1, y1);
  const mix = (i: number) => {
    const top = a[i] * (1 - tx) + b[i] * tx;
    const bot = c[i] * (1 - tx) + d[i] * tx;
    return top * (1 - ty) + bot * ty;
  };
  return [mix(0), mix(1), mix(2), mix(3)];
}

async function toSample(
  canvas: HTMLCanvasElement,
  frame: [number, number, number, number],
): Promise<Sample> {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return { data, width: canvas.width, height: canvas.height, frame };
}

async function globeSample(year: number, photo: boolean): Promise<Sample> {
  const img = await loadGlobeTexture(year, photo);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d");
  ctx.drawImage(img, 0, 0);
  return toSample(canvas, [-180, -90, 180, 90]);
}

function paintLights(
  ctx: CanvasRenderingContext2D,
  proj: GeoProjection,
  country: Feature,
  sample: Sample,
  w: number,
  h: number,
) {
  const image = ctx.createImageData(w, h);
  const dest = image.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ll = proj.invert?.([x + 0.5, y + 0.5]);
      const o = (y * w + x) * 4;
      if (!ll || !Number.isFinite(ll[0])) {
        dest[o + 3] = 0;
        continue;
      }
      const px = bilinear(sample, ll[0], ll[1]);
      if (!px || px[3] < 8) {
        dest[o + 3] = 0;
        continue;
      }
      dest[o] = px[0];
      dest[o + 1] = px[1];
      dest[o + 2] = px[2];
      dest[o + 3] = 255;
    }
  }
  ctx.clearRect(0, 0, w, h);
  ctx.putImageData(image, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#12141a";
  ctx.beginPath();
  geoPath(proj, ctx)(country);
  ctx.fill();
  ctx.restore();
  ctx.save();
  const hole = new Path2D();
  hole.rect(0, 0, w, h);
  addRings(hole, country, proj);
  ctx.clip(hole, "evenodd");
  ctx.fillStyle = "rgba(8,9,11,0.78)";
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function paintLines(
  ctx: CanvasRenderingContext2D,
  proj: GeoProjection,
  country: Feature,
  regions: Feature[],
  activeId: string | null,
  w: number,
  h: number,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const region of regions) {
    const id = String(region.properties?.id ?? "");
    const on = id && id === activeId;
    ctx.beginPath();
    geoPath(proj, ctx)(region);
    if (on) {
      ctx.fillStyle = "rgba(231,161,90,0.14)";
      ctx.fill();
    }
    ctx.strokeStyle = on ? "rgba(255,214,166,0.95)" : "rgba(255,255,255,0.72)";
    ctx.lineWidth = on ? 1.4 : 0.7;
    ctx.stroke();
  }
  ctx.beginPath();
  geoPath(proj, ctx)(country);
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = 1.35;
  ctx.stroke();
}

export default function CountryMap({
  country,
  regions,
  year,
  baseline,
  photo,
  grade,
  backgrounds,
  activeId,
  onActive,
}: {
  country: CountrySeries;
  regions: RegionSeries[];
  year: number;
  baseline: number | null;
  photo: boolean;
  grade: Grade;
  backgrounds: Record<string, number>;
  activeId: string | null;
  onActive: (id: string | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const lineRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const [status, setStatus] = useState("Reading nights");
  const [swipe, setSwipe] = useState(0.52);
  const drag = useRef(false);
  const lastHit = useRef<string | null>(null);
  const topo = useRef<{ country: Feature; regions: Feature[] } | null>(null);
  const samples = useRef<Map<number, Sample>>(new Map());
  const paintRef = useRef<() => void>(() => {});
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      setSize({
        w: Math.max(320, Math.round(rect.width * dpr)),
        h: Math.max(240, Math.round(rect.height * dpr)),
      });
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancel = false;
    fetch(`/topo/admin1/${country.iso3}.json`)
      .then((r) => r.json())
      .then((doc: Topology) => {
        if (cancel) return;
        const countryFc = topoFeature(doc, doc.objects.country as GeometryCollection) as unknown as FeatureCollection;
        const regionFc = topoFeature(doc, doc.objects.regions as GeometryCollection) as unknown as FeatureCollection;
        topo.current = {
          country: orientFeature(countryFc.features[0]),
          regions: regionFc.features.map(orientFeature),
        };
        paintRef.current();
      })
      .catch(() => {
        topo.current = null;
      });
    return () => {
      cancel = true;
    };
  }, [country.iso3]);

  useEffect(() => {
    const ctrl = new AbortController();
    samples.current.clear();
    let cancel = false;
    const years = photo ? [2012, 2016] : baseline != null ? [year, baseline] : [year];
    setStatus(photo ? "NASA Black Marble" : `Compositing ${year}`);

    async function loadYear(y: number) {
      if (country.wrap || !country.frame) {
        return globeSample(y, photo && (y === 2012 || y === 2016));
      }
      if (photo && (y === 2012 || y === 2016)) {
        const canvas = await loadMarble({ year: y, frame: country.frame, signal: ctrl.signal });
        return toSample(canvas, country.frame);
      }
      try {
        const canvas = await loadGradedComposite({
          year: y,
          frame: country.frame,
          grade,
          bg: backgrounds[String(y)] ?? 8,
          signal: ctrl.signal,
        });
        return toSample(canvas, country.frame);
      } catch {
        return globeSample(y, false);
      }
    }

    (async () => {
      for (const y of years) {
        try {
          const sample = await loadYear(y);
          if (cancel) return;
          samples.current.set(y, sample);
          setStatus("");
          paintRef.current();
        } catch {
          if (!cancel) setStatus("Imagery unavailable for this date");
        }
      }
    })();

    return () => {
      cancel = true;
      ctrl.abort();
    };
  }, [country.iso3, country.frame, country.wrap, year, baseline, photo, grade, backgrounds]);

  useEffect(() => {
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, swipe, year, baseline, photo]);

  useEffect(() => {
    const doc = topo.current;
    const line = lineRef.current;
    if (!doc || !line) return;
    const ctx = line.getContext("2d");
    const proj = (line as HTMLCanvasElement & { __proj?: GeoProjection }).__proj;
    if (!ctx || !proj) return;
    paintLines(ctx, proj, doc.country, doc.regions, activeId, line.width, line.height);
  }, [activeId]);

  function paint() {
    const doc = topo.current;
    const base = baseRef.current;
    const over = overRef.current;
    const line = lineRef.current;
    if (!doc || !base || !over || !line) return;
    const { w, h } = size;
    for (const canvas of [base, over, line]) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    }
    const proj = projectFeature(country.iso3, doc.country, w, h);
    const scale = proj.scale();
    const [tx, ty] = proj.translate();
    const zoom = view.current.zoom;
    proj.scale(scale * zoom);
    proj.translate([w / 2 + (tx - w / 2) * zoom + view.current.x, h / 2 + (ty - h / 2) * zoom + view.current.y]);
    const bctx = base.getContext("2d");
    const octx = over.getContext("2d");
    const lctx = line.getContext("2d");
    if (!bctx || !octx || !lctx) return;
    const primary = samples.current.get(photo ? 2016 : year) ?? samples.current.get(year);
    const secondary = baseline != null ? samples.current.get(photo ? 2012 : baseline) : undefined;
    if (primary) paintLights(bctx, proj, doc.country, primary, w, h);
    else {
      bctx.clearRect(0, 0, w, h);
      bctx.fillStyle = "#12141a";
      bctx.beginPath();
      geoPath(proj, bctx)(doc.country);
      bctx.fill();
    }
    if (secondary && baseline != null) paintLights(octx, proj, doc.country, secondary, w, h);
    else octx.clearRect(0, 0, w, h);
    paintLines(lctx, proj, doc.country, doc.regions, activeId, w, h);
    line.dataset.proj = "1";
    (line as HTMLCanvasElement & { __proj?: GeoProjection }).__proj = proj;
    (line as HTMLCanvasElement & { __regions?: Feature[] }).__regions = doc.regions;
  }
  paintRef.current = paint;

  function hitRegion(event: React.PointerEvent<HTMLDivElement>) {
    const canvas = lineRef.current as (HTMLCanvasElement & { __proj?: GeoProjection; __regions?: Feature[] }) | null;
    if (!canvas?.__proj) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * canvas.height;
    const ll = canvas.__proj.invert?.([x, y]);
    if (!ll) return null;
    for (const region of canvas.__regions ?? []) {
      if (geoContains(region, ll)) return String(region.properties?.id ?? "") || null;
    }
    return null;
  }

  const compare = baseline != null;

  return (
    <div
      ref={wrapRef}
      className="map"
      onWheel={(e) => {
        e.preventDefault();
        const next = Math.min(8, Math.max(1, view.current.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
        view.current.zoom = next;
        if (next === 1) {
          view.current.x = 0;
          view.current.y = 0;
        }
        paintRef.current();
      }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".swipe")) return;
        pan.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y };
      }}
      onPointerMove={(e) => {
        if (drag.current && wrapRef.current) {
          const rect = wrapRef.current.getBoundingClientRect();
          setSwipe(Math.min(0.96, Math.max(0.04, (e.clientX - rect.left) / rect.width)));
          return;
        }
        if (pan.current && view.current.zoom > 1) {
          const canvas = lineRef.current;
          const rect = wrapRef.current?.getBoundingClientRect();
          if (canvas && rect) {
            const sx = canvas.width / rect.width;
            const sy = canvas.height / rect.height;
            view.current.x = pan.current.vx + (e.clientX - pan.current.x) * sx;
            view.current.y = pan.current.vy + (e.clientY - pan.current.y) * sy;
            paintRef.current();
          }
          return;
        }
        const id = hitRegion(e);
        if (id !== lastHit.current) {
          lastHit.current = id;
          onActive(id);
        }
      }}
      onPointerLeave={() => {
        drag.current = false;
        onActive(null);
      }}
      onPointerUp={() => {
        drag.current = false;
        pan.current = null;
      }}
      onDoubleClick={() => {
        view.current = { zoom: 1, x: 0, y: 0 };
        paintRef.current();
      }}
    >
      <canvas ref={baseRef} className="layer" />
      <canvas
        ref={overRef}
        className="layer"
        style={compare ? { clipPath: `inset(0 ${100 - swipe * 100}% 0 0)` } : { visibility: "hidden" }}
      />
      <canvas ref={lineRef} className="layer lines" aria-label={`Night lights, ${country.name}, ${year}`} />
      {compare && (
        <div
          className="swipe"
          style={{ left: `${swipe * 100}%` }}
          onPointerDown={(e) => {
            drag.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
        >
          <span>
            {photo ? "2012" : baseline} · {photo ? "2016" : year}
          </span>
        </div>
      )}
      {status && <p className="map-status">{status}</p>}
      <div className="map-zoom">
        <button
          type="button"
          onClick={() => {
            view.current.zoom = Math.min(8, view.current.zoom * 1.4);
            paintRef.current();
          }}
        >
          Zoom in
        </button>
        <button
          type="button"
          onClick={() => {
            view.current = { zoom: 1, x: 0, y: 0 };
            paintRef.current();
          }}
        >
          Fit
        </button>
      </div>
      <p className="map-caption">
        {regions.length} admin-1 {regions.length === 1 ? "region" : "regions"}
        {country.low ? " · low sample" : ""}
      </p>
    </div>
  );
}
