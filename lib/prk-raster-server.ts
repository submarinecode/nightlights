/**
 * Build a native-resolution North Korea raster from VNP46A2.
 * EARTHDATA_TOKEN is read from the environment and never returned.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const TILES: Record<string, [number, number, number, number]> = {
  h30v04: [120, 40, 130, 50],
  h30v05: [120, 30, 130, 40],
  h31v04: [130, 40, 140, 50],
  h31v05: [130, 30, 140, 40],
};
const NEEDED = Object.keys(TILES);
const CACHE = "/tmp/prk-raster";
const H5 = "/tmp/prk-h5-raster";

type Header = {
  width: number;
  height: number;
  west: number;
  south: number;
  east: number;
  north: number;
  res: number;
  preview: number;
  threshold: number;
};

function loadNational(): { header: Header; national: Uint8Array } {
  const raw = gunzipSync(readFileSync(path.join(process.cwd(), "data/prk/zones.bin.gz")));
  const headerLen = raw.readUInt32LE(0);
  const header = JSON.parse(raw.subarray(4, 4 + headerLen).toString()) as Header;
  const cells = header.width * header.height;
  const national = raw.subarray(4 + headerLen, 4 + headerLen + cells);
  return { header, national };
}

function yday(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const start = Date.UTC(y, 0, 1);
  const day = Date.UTC(y, m - 1, d);
  const doy = Math.round((day - start) / 86400000) + 1;
  return `A${y}${String(doy).padStart(3, "0")}`;
}

async function granuleUrls(iso: string): Promise<Record<string, { href: string; name: string }>> {
  const found = new Map<string, { prod: string; href: string; name: string }>();
  const params = new URLSearchParams({
    short_name: "VNP46A2",
    version: "2",
    temporal: `${iso}T00:00:00Z,${iso}T23:59:59Z`,
    bounding_box: "123.90,37.40,131.10,43.20",
    page_size: "200",
  });
  const res = await fetch(`https://cmr.earthdata.nasa.gov/search/granules.json?${params}`, {
    headers: { "User-Agent": "NightEye/1.0" },
  });
  if (!res.ok) throw new Error(`CMR HTTP ${res.status}`);
  const entries = ((await res.json()) as { feed?: { entry?: { links?: { href?: string }[] }[] } }).feed?.entry ?? [];
  const code = yday(iso);
  for (const entry of entries) {
    for (const link of entry.links ?? []) {
      const href = link.href || "";
      if (!href.endsWith(".h5") || href.startsWith("s3:")) continue;
      const name = href.split("/").pop() || "";
      const parts = name.split(".");
      if (parts.length < 5 || parts[1] !== code || !NEEDED.includes(parts[2])) continue;
      const prev = found.get(parts[2]);
      if (!prev || parts[4] > prev.prod) found.set(parts[2], { prod: parts[4], href, name });
    }
  }
  const out: Record<string, { href: string; name: string }> = {};
  for (const [tile, item] of found) out[tile] = { href: item.href, name: item.name };
  return out;
}

async function download(href: string, name: string, token: string): Promise<string> {
  mkdirSync(H5, { recursive: true });
  const dest = path.join(H5, name);
  if (existsSync(dest)) return dest;
  const res = await fetch(href, { headers: { Authorization: `Bearer ${token}`, "User-Agent": "NightEye/1.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${name}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

function copySlice(
  target: Float32Array | Uint8Array | Uint16Array,
  values: ArrayLike<number>,
  row0: number,
  col0: number,
  nRows: number,
  nCols: number,
  width: number,
) {
  for (let r = 0; r < nRows; r++) {
    const src = r * nCols;
    const dst = (row0 + r) * width + col0;
    for (let c = 0; c < nCols; c++) target[dst + c] = values[src + c];
  }
}

export async function buildRaster(iso: string, token: string): Promise<Buffer> {
  mkdirSync(CACHE, { recursive: true });
  const packedPath = path.join(CACHE, `${iso}.bin.gz`);
  if (existsSync(packedPath)) return readFileSync(packedPath);

  const { header, national } = loadNational();
  const urls = await granuleUrls(iso);
  if (!Object.keys(urls).length) throw new Error("no granules");

  const paths: Record<string, string> = {};
  await Promise.all(
    Object.entries(urls).map(async ([tile, item]) => {
      paths[tile] = await download(item.href, item.name, token);
    }),
  );

  const h5wasm = await import("h5wasm/node");
  await h5wasm.ready;
  const cells = header.width * header.height;
  const ntl = new Float32Array(cells);
  ntl.fill(Number.NaN);
  const qf = new Uint8Array(cells);
  qf.fill(255);
  const cloud = new Uint16Array(cells);
  cloud.fill(65535);
  const snow = new Uint8Array(cells);
  snow.fill(255);
  const lunar = new Float32Array(cells);
  lunar.fill(Number.NaN);
  const base = "/HDFEOS/GRIDS/VIIRS_Grid_DNB_2d/Data Fields";

  for (const [tile, file] of Object.entries(paths)) {
    const [west, south, east, north] = TILES[tile];
    const rows: number[] = [];
    const cols: number[] = [];
    for (let r = 0; r < header.height; r++) {
      const lat = header.north - r * header.res;
      if (lat <= north + 1e-8 && lat > south + 1e-8) rows.push(r);
    }
    for (let c = 0; c < header.width; c++) {
      const lon = header.west + c * header.res;
      if (lon >= west - 1e-8 && lon < east - 1e-8) cols.push(c);
    }
    if (!rows.length || !cols.length) continue;
    const tr0 = Math.round((north - (header.north - rows[0] * header.res)) / header.res);
    const tc0 = Math.round((header.west + cols[0] * header.res - west) / header.res);
    const handle = new h5wasm.File(file, "r");
    try {
      const slice = (name: string) =>
        (handle.get(`${base}/${name}`) as unknown as { slice: (s: number[][]) => ArrayLike<number> }).slice([
          [tr0, tr0 + rows.length],
          [tc0, tc0 + cols.length],
        ]);
      copySlice(ntl, slice("DNB_BRDF-Corrected_NTL"), rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(qf, slice("Mandatory_Quality_Flag"), rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(cloud, slice("QF_Cloud_Mask"), rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(snow, slice("Snow_Flag"), rows[0], cols[0], rows.length, cols.length, header.width);
      try {
        copySlice(lunar, slice("DNB_Lunar_Irradiance"), rows[0], cols[0], rows.length, cols.length, header.width);
      } catch {
        /* lunar field absent on this granule */
      }
    } finally {
      handle.close();
    }
  }

  const radiance = new Uint16Array(cells);
  radiance.fill(65535);
  const flags = new Uint8Array(cells);
  const lunarVals: number[] = [];
  let landN = 0;
  let eligible = 0;
  let clear = 0;
  let cloudy = 0;
  let brightSnow = 0;
  let poor = 0;
  for (let i = 0; i < cells; i++) {
    if (!national[i]) continue;
    landN++;
    const knownCloud = cloud[i] !== 65535 && ((cloud[i] >> 6) & 3) >= 2;
    const valid = ntl[i] > -100 && qf[i] !== 255;
    const snowy = snow[i] === 1 && valid;
    if (snowy && ntl[i] >= 3) brightSnow++;
    if (!snowy) {
      eligible++;
      if (qf[i] >= 1 && qf[i] <= 5) poor++;
    }
    if (knownCloud || (qf[i] === 255 && !snowy)) cloudy++;
    if (Number.isFinite(lunar[i]) && lunar[i] > -100) lunarVals.push(lunar[i]);

    let flag = 6;
    if (!valid) flag = 5;
    else if (snowy) flag = 3;
    else if (knownCloud) flag = 2;
    else if (qf[i] !== 0) flag = 4;
    else if (qf[i] === 0 && !knownCloud && ntl[i] > -100) {
      flag = 1;
      clear++;
    }
    flags[i] = flag;
    if (valid) {
      const scaled = Math.round(Math.max(0, ntl[i]) * 20);
      radiance[i] = Math.min(65534, scaled);
    }
  }
  landN = landN || 1;
  eligible = eligible || 1;
  const clearFrac = clear / eligible;
  const cloudFrac = cloudy / landN;
  const snowFrac = brightSnow / landN;
  const poorFrac = poor / eligible;
  let quality = 0;
  if (snowFrac >= 0.12) quality = 3;
  else if (clearFrac < 0.5) {
    quality = cloudFrac < 0.15 && poorFrac < 0.15 ? 4 : 2;
    if (poorFrac >= 0.2 && cloudFrac < 0.2) quality = 1;
  } else if (poorFrac > 0.35) {
    quality = 1;
  }

  lunarVals.sort((a, b) => a - b);
  const lunarMedian = lunarVals.length ? lunarVals[Math.floor(lunarVals.length / 2)] : Number.NaN;

  const headerBytes = 40;
  const raw = Buffer.alloc(headerBytes + cells * 2 + cells);
  raw.write("NER1", 0);
  raw.writeUInt16LE(header.width, 4);
  raw.writeUInt16LE(header.height, 6);
  raw.writeFloatLE(header.west, 8);
  raw.writeFloatLE(header.south, 12);
  raw.writeFloatLE(header.east, 16);
  raw.writeFloatLE(header.north, 20);
  raw.writeFloatLE(header.res, 24);
  raw.writeUInt8(quality, 28);
  raw.writeUInt8(Object.keys(paths).length, 29);
  raw.writeFloatLE(lunarMedian, 32);
  Buffer.from(radiance.buffer, radiance.byteOffset, radiance.byteLength).copy(raw, headerBytes);
  Buffer.from(flags.buffer, flags.byteOffset, flags.byteLength).copy(raw, headerBytes + cells * 2);
  const packed = gzipSync(raw, { level: 6 });
  writeFileSync(packedPath, packed);
  return packed;
}
