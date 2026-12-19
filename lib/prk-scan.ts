/** Decode and scan a native North Korea radiance pack. Values come from the raster, not from estimates. */

export const FLAG_OUT = 0;
export const FLAG_CLEAR = 1;
export const FLAG_CLOUD = 2;
export const FLAG_SNOW = 3;
export const FLAG_POOR = 4;
export const FLAG_FILL = 5;
export const FLAG_OTHER = 6;

export const FLAG_LABEL = ["outside", "clear", "cloud", "snow", "poor", "fill", "unobserved"] as const;

export type PrkRaster = {
  width: number;
  height: number;
  west: number;
  south: number;
  east: number;
  north: number;
  res: number;
  quality: number;
  tiles: number;
  lunar: number;
  /** Radiance in nW/cm²/sr. NaN when the pixel has no valid retrieval. */
  ntl: Float32Array;
  flags: Uint8Array;
};

export type Hotspot = {
  id: number;
  lon: number;
  lat: number;
  pixels: number;
  areaKm2: number;
  peak: number;
  integrated: number;
  baseline: number | null;
  delta: number | null;
  name: string;
};

export type Inspect = {
  lon: number;
  lat: number;
  col: number;
  row: number;
  radiance: number | null;
  flag: number;
  baseline: number | null;
  delta: number | null;
};

export type ScanMetrics = {
  observed: number;
  litPixels: number;
  litKm2: number;
  peak: number;
  integrated: number;
  coreShare: number;
  concentration: number;
  faintShare: number;
  cloudShare: number;
  snowShare: number;
  poorShare: number;
};

const cache = new Map<string, Promise<PrkRaster>>();

export function pixelKm2(lat: number, res: number): number {
  const km = 111.319490793 * res;
  return km * km * Math.cos((lat * Math.PI) / 180);
}

export function lonLatOf(raster: PrkRaster, col: number, row: number): [number, number] {
  return [raster.west + (col + 0.5) * raster.res, raster.north - (row + 0.5) * raster.res];
}

export function cellOf(raster: PrkRaster, lon: number, lat: number): [number, number] | null {
  const col = Math.floor((lon - raster.west) / raster.res);
  const row = Math.floor((raster.north - lat) / raster.res);
  if (col < 0 || row < 0 || col >= raster.width || row >= raster.height) return null;
  return [col, row];
}

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function decodeRaster(buf: ArrayBuffer): PrkRaster {
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "NER1") throw new Error("bad raster");
  const width = view.getUint16(4, true);
  const height = view.getUint16(6, true);
  const cells = width * height;
  const header = 40;
  if (buf.byteLength < header + cells * 3) throw new Error("short raster");
  const radiance = new Uint16Array(buf, header, cells);
  const flags = new Uint8Array(buf, header + cells * 2, cells);
  const ntl = new Float32Array(cells);
  for (let i = 0; i < cells; i++) {
    ntl[i] = radiance[i] === 65535 ? Number.NaN : radiance[i] / 20;
  }
  return {
    width,
    height,
    west: view.getFloat32(8, true),
    south: view.getFloat32(12, true),
    east: view.getFloat32(16, true),
    north: view.getFloat32(20, true),
    res: view.getFloat32(24, true),
    quality: view.getUint8(28),
    tiles: view.getUint8(29),
    lunar: view.getFloat32(32, true),
    ntl,
    flags: new Uint8Array(flags),
  };
}

export function loadRaster(stamp: string): Promise<PrkRaster> {
  const hit = cache.get(stamp);
  if (hit) return hit;
  const pending = (async () => {
    const res = await fetch(`/api/prk/raster/${stamp}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error || `raster ${res.status}`);
    }
    return decodeRaster(await gunzip(await res.arrayBuffer()));
  })();
  cache.set(stamp, pending);
  pending.catch(() => cache.delete(stamp));
  return pending;
}

export function scanMetrics(raster: PrkRaster, threshold = 2): ScanMetrics {
  let land = 0;
  let observed = 0;
  let litPixels = 0;
  let litKm2 = 0;
  let peak = 0;
  let integrated = 0;
  let core = 0;
  let faint = 0;
  let cloud = 0;
  let snow = 0;
  let poor = 0;
  const litValues: number[] = [];
  for (let row = 0; row < raster.height; row++) {
    const lat = raster.north - (row + 0.5) * raster.res;
    const area = pixelKm2(lat, raster.res);
    for (let col = 0; col < raster.width; col++) {
      const i = row * raster.width + col;
      const flag = raster.flags[i];
      if (flag === FLAG_OUT) continue;
      land++;
      if (flag === FLAG_CLOUD) cloud++;
      else if (flag === FLAG_SNOW) snow++;
      else if (flag === FLAG_POOR) poor++;
      if (flag !== FLAG_CLEAR) continue;
      observed++;
      const v = raster.ntl[i];
      if (!Number.isFinite(v)) continue;
      if (v >= 0.5 && v < threshold) faint++;
      if (v < threshold) continue;
      litPixels++;
      litKm2 += area;
      integrated += v * area;
      if (v > peak) peak = v;
      if (v >= 10) core += v * area;
      litValues.push(v * area);
    }
  }
  litValues.sort((a, b) => b - a);
  const topN = Math.max(1, Math.ceil(litValues.length * 0.1));
  let top = 0;
  for (let i = 0; i < Math.min(topN, litValues.length); i++) top += litValues[i];
  const denom = land || 1;
  return {
    observed,
    litPixels,
    litKm2,
    peak,
    integrated,
    coreShare: integrated > 0 ? core / integrated : 0,
    concentration: integrated > 0 ? top / integrated : 0,
    faintShare: observed ? faint / observed : 0,
    cloudShare: cloud / denom,
    snowShare: snow / denom,
    poorShare: poor / denom,
  };
}

export function findHotspots(
  raster: PrkRaster,
  cities: { id: string; name: string; lon: number; lat: number; km: number }[],
  baseline: PrkRaster | null,
  threshold = 2,
): Hotspot[] {
  const { width, height } = raster;
  const seen = new Uint8Array(width * height);
  const spots: Hotspot[] = [];
  const stack: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || raster.flags[start] !== FLAG_CLEAR || !(raster.ntl[start] >= threshold)) continue;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let pixels = 0;
    let sumLon = 0;
    let sumLat = 0;
    let peak = 0;
    let integrated = 0;
    let baseIntegrated = 0;
    let baseSeen = 0;
    const members: number[] = [];
    while (stack.length) {
      const i = stack.pop() as number;
      members.push(i);
      const col = i % width;
      const row = (i / width) | 0;
      const [lon, lat] = lonLatOf(raster, col, row);
      const area = pixelKm2(lat, raster.res);
      const v = raster.ntl[i];
      pixels++;
      sumLon += lon;
      sumLat += lat;
      if (v > peak) peak = v;
      integrated += v * area;
      if (baseline && baseline.width === width && baseline.flags[i] === FLAG_CLEAR && Number.isFinite(baseline.ntl[i])) {
        baseIntegrated += baseline.ntl[i] * area;
        baseSeen++;
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nc = col + dx;
          const nr = row + dy;
          if (nc < 0 || nr < 0 || nc >= width || nr >= height) continue;
          const j = nr * width + nc;
          if (seen[j] || raster.flags[j] !== FLAG_CLEAR || !(raster.ntl[j] >= threshold)) continue;
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (pixels < 4) continue;
    const lon = sumLon / pixels;
    const lat = sumLat / pixels;
    let areaKm2 = 0;
    for (const i of members) {
      const row = (i / width) | 0;
      areaKm2 += pixelKm2(raster.north - (row + 0.5) * raster.res, raster.res);
    }
    let name = "cluster";
    let best = Infinity;
    for (const city of cities) {
      const d = Math.hypot((city.lon - lon) * Math.cos((lat * Math.PI) / 180), city.lat - lat) * 111.32;
      if (d < city.km && d < best) {
        best = d;
        name = city.name;
      }
    }
    const baseOk = baseline && baseSeen / pixels >= 0.5;
    spots.push({
      id: spots.length,
      lon,
      lat,
      pixels,
      areaKm2,
      peak,
      integrated,
      baseline: baseOk ? baseIntegrated : null,
      delta: baseOk ? integrated - baseIntegrated : null,
      name,
    });
  }
  spots.sort((a, b) => b.integrated - a.integrated);
  return spots.slice(0, 48).map((spot, id) => ({ ...spot, id }));
}

export function inspectAt(raster: PrkRaster, lon: number, lat: number, baseline: PrkRaster | null): Inspect | null {
  const cell = cellOf(raster, lon, lat);
  if (!cell) return null;
  const [col, row] = cell;
  const i = row * raster.width + col;
  const radiance = Number.isFinite(raster.ntl[i]) ? raster.ntl[i] : null;
  let base: number | null = null;
  if (baseline && baseline.width === raster.width && Number.isFinite(baseline.ntl[i])) base = baseline.ntl[i];
  return {
    lon,
    lat,
    col,
    row,
    radiance,
    flag: raster.flags[i],
    baseline: base,
    delta: radiance != null && base != null ? radiance - base : null,
  };
}

export function radiusScan(
  raster: PrkRaster,
  lon: number,
  lat: number,
  radiusKm: number,
  baseline: PrkRaster | null,
): { pixels: number; observed: number; peak: number; mean: number | null; integrated: number; delta: number | null } {
  let pixels = 0;
  let observed = 0;
  let peak = 0;
  let sum = 0;
  let integrated = 0;
  let baseIntegrated = 0;
  let baseSeen = 0;
  const cos = Math.cos((lat * Math.PI) / 180);
  for (let row = 0; row < raster.height; row++) {
    const plat = raster.north - (row + 0.5) * raster.res;
    if (Math.abs(plat - lat) * 111.32 > radiusKm + 1) continue;
    const area = pixelKm2(plat, raster.res);
    for (let col = 0; col < raster.width; col++) {
      const plon = raster.west + (col + 0.5) * raster.res;
      const dist = Math.hypot((plon - lon) * cos, plat - lat) * 111.32;
      if (dist > radiusKm) continue;
      pixels++;
      const i = row * raster.width + col;
      if (raster.flags[i] !== FLAG_CLEAR || !Number.isFinite(raster.ntl[i])) continue;
      observed++;
      const v = raster.ntl[i];
      sum += v;
      integrated += v * area;
      if (v > peak) peak = v;
      if (baseline && baseline.flags[i] === FLAG_CLEAR && Number.isFinite(baseline.ntl[i])) {
        baseIntegrated += baseline.ntl[i] * area;
        baseSeen++;
      }
    }
  }
  return {
    pixels,
    observed,
    peak,
    mean: observed ? sum / observed : null,
    integrated,
    delta: baseSeen && baseSeen / Math.max(1, observed) >= 0.5 ? integrated - baseIntegrated : null,
  };
}

/** Color for a clear radiance sample. Unobserved pixels stay transparent. */
export function radianceColor(value: number, flag: number): [number, number, number, number] {
  if (flag !== FLAG_CLEAR || !Number.isFinite(value) || value < 0.4) return [0, 0, 0, 0];
  if (value < 2) return [42, 32, 22, 90];
  const t = Math.min(1, Math.log1p(value) / Math.log1p(48));
  return [110 + t * 145, 48 + t * 180, 16 + t * 190, 255];
}

export function diffColor(delta: number): [number, number, number, number] {
  const mag = Math.abs(delta);
  if (mag < 2) return [0, 0, 0, 0];
  const t = Math.min(1, Math.log1p(mag) / Math.log1p(40));
  if (delta > 0) return [255, 170 + (1 - t) * 40, 80, 40 + t * 200];
  return [70, 140, 220, 40 + t * 200];
}
