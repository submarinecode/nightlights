#!/usr/bin/env node
/**
 * Fetch the next VNP46A2 night for North Korea.
 * EARTHDATA_TOKEN is read from the environment and never printed.
 *
 *   node scripts/cron-prk.mjs
 *   node scripts/cron-prk.mjs --date 2019-10-15 --dry-run
 */
import { gunzipSync, deflateSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public", "prk");
const cache = "/tmp/prk-h5";
const TILES = {
  h30v04: [120, 40, 130, 50],
  h30v05: [120, 30, 130, 40],
  h31v04: [130, 40, 140, 50],
  h31v05: [130, 30, 140, 40],
};
const NEEDED = Object.keys(TILES);
const Q_GOOD = 0;
const Q_POOR = 1;
const Q_CLOUD = 2;
const Q_SNOW = 3;
const Q_MISSING = 4;

const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const dateFlag = args.includes("--date") ? args[args.indexOf("--date") + 1] : null;

function log(message) {
  console.log(message);
}

function loadZones() {
  const raw = gunzipSync(readFileSync(path.join(root, "data/prk/zones.bin.gz")));
  const headerLen = raw.readUInt32LE(0);
  const header = JSON.parse(raw.subarray(4, 4 + headerLen).toString());
  let offset = 4 + headerLen;
  const cells = header.width * header.height;
  const national = raw.subarray(offset, offset + cells);
  offset += cells;
  const province = raw.subarray(offset, offset + cells);
  offset += cells;
  const cities = [];
  for (let i = 0; i < header.nCities; i++) {
    cities.push(raw.subarray(offset, offset + cells));
    offset += cells;
  }
  const area = new Float32Array(header.height);
  const dlat = 111.319490793 * header.res;
  for (let r = 0; r < header.height; r++) {
    const lat = header.north - r * header.res;
    area[r] = dlat * dlat * Math.cos((lat * Math.PI) / 180);
  }
  return { header, national, province, cities, area };
}

async function cmr(start, end) {
  const found = new Map();
  for (let page = 1; page < 8; page++) {
    const params = new URLSearchParams({
      short_name: "VNP46A2",
      version: "2",
      temporal: `${start}T00:00:00Z,${end}T23:59:59Z`,
      bounding_box: "123.90,37.40,131.10,43.20",
      page_size: "2000",
      page_num: String(page),
    });
    const res = await fetch(`https://cmr.earthdata.nasa.gov/search/granules.json?${params}`, {
      headers: { "User-Agent": "NightEye/1.0" },
    });
    if (!res.ok) throw new Error(`CMR HTTP ${res.status}`);
    const entries = (await res.json()).feed?.entry ?? [];
    for (const entry of entries) {
      for (const link of entry.links ?? []) {
        const href = link.href || "";
        if (!href.endsWith(".h5") || href.startsWith("s3:")) continue;
        const name = href.split("/").pop();
        const parts = name.split(".");
        if (parts.length < 5 || !NEEDED.includes(parts[2])) continue;
        const [code, tile, prod] = [parts[1], parts[2], parts[4]];
        const slot = found.get(code) ?? new Map();
        const prev = slot.get(tile);
        if (!prev || prod > prev.prod) slot.set(tile, { prod, href, name });
        found.set(code, slot);
      }
    }
    if (entries.length < 2000) break;
  }
  return found;
}

async function download(href, name, token) {
  mkdirSync(cache, { recursive: true });
  const dest = path.join(cache, name);
  if (existsSync(dest)) return dest;
  const res = await fetch(href, { headers: { Authorization: `Bearer ${token}`, "User-Agent": "NightEye/1.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${name}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

function copySlice(target, values, row0, col0, nRows, nCols, width, fillOk) {
  for (let r = 0; r < nRows; r++) {
    const src = r * nCols;
    const dst = (row0 + r) * width + col0;
    for (let c = 0; c < nCols; c++) target[dst + c] = values[src + c];
  }
  return fillOk;
}

async function mosaic(paths, zones) {
  const h5wasm = await import("h5wasm/node");
  await h5wasm.ready;
  const { header } = zones;
  const cells = header.width * header.height;
  const ntl = new Float32Array(cells);
  ntl.fill(NaN);
  const qf = new Uint8Array(cells);
  qf.fill(255);
  const cloud = new Uint16Array(cells);
  cloud.fill(65535);
  const snow = new Uint8Array(cells);
  snow.fill(255);
  const base = "/HDFEOS/GRIDS/VIIRS_Grid_DNB_2d/Data Fields";
  for (const [tile, file] of Object.entries(paths)) {
    const [west, south, east, north] = TILES[tile];
    const rows = [];
    const cols = [];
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
    const tr1 = tr0 + rows.length;
    const tc1 = tc0 + cols.length;
    const handle = new h5wasm.File(file, "r");
    try {
      const ntlSlice = handle.get(base + "/DNB_BRDF-Corrected_NTL").slice([[tr0, tr1], [tc0, tc1]]);
      const qfSlice = handle.get(base + "/Mandatory_Quality_Flag").slice([[tr0, tr1], [tc0, tc1]]);
      const cloudSlice = handle.get(base + "/QF_Cloud_Mask").slice([[tr0, tr1], [tc0, tc1]]);
      const snowSlice = handle.get(base + "/Snow_Flag").slice([[tr0, tr1], [tc0, tc1]]);
      copySlice(ntl, ntlSlice, rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(qf, qfSlice, rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(cloud, cloudSlice, rows[0], cols[0], rows.length, cols.length, header.width);
      copySlice(snow, snowSlice, rows[0], cols[0], rows.length, cols.length, header.width);
    } finally {
      handle.close();
    }
  }
  return { ntl, qf, cloud, snow };
}

function classify(ntl, qf, cloud, snow, land) {
  const cells = land.length;
  const observable = new Uint8Array(cells);
  let landN = 0;
  let eligible = 0;
  let clear = 0;
  let cloudy = 0;
  let brightSnow = 0;
  let poor = 0;
  for (let i = 0; i < cells; i++) {
    if (!land[i]) continue;
    landN++;
    const knownCloud = cloud[i] !== 65535 && ((cloud[i] >> 6) & 3) >= 2;
    const valid = ntl[i] > -100 && qf[i] !== 255;
    const snowy = snow[i] === 1 && valid;
    if (snowy && ntl[i] >= 3) brightSnow++;
    if (!snowy) {
      eligible++;
      if (qf[i] >= 1 && qf[i] <= 5) poor++;
      if (qf[i] === 0 && !knownCloud && ntl[i] > -100) {
        observable[i] = 1;
        clear++;
      }
    }
    if (knownCloud || (qf[i] === 255 && !snowy)) cloudy++;
  }
  landN = landN || 1;
  eligible = eligible || 1;
  const clearFrac = clear / eligible;
  const cloudFrac = cloudy / landN;
  const snowFrac = brightSnow / landN;
  const poorFrac = poor / eligible;
  let quality = Q_GOOD;
  if (snowFrac >= 0.12) quality = Q_SNOW;
  else if (clearFrac < 0.5) {
    quality = cloudFrac < 0.15 && poorFrac < 0.15 ? Q_MISSING : Q_CLOUD;
    if (poorFrac >= 0.2 && cloudFrac < 0.2) quality = Q_POOR;
  } else if (poorFrac > 0.35) quality = Q_POOR;
  return { observable, quality };
}

function zoneSum(ntl, observable, zone, area, width, threshold) {
  let sum = 0;
  let lit = 0;
  for (let i = 0; i < ntl.length; i++) {
    if (!observable[i] || !zone[i] || ntl[i] < threshold) continue;
    const weight = area[(i / width) | 0];
    sum += ntl[i] * weight;
    lit += weight;
  }
  return [Math.round(sum * 10) / 10, Math.round(lit * 10) / 10];
}

function score(grids, zones) {
  const { header, national, province, cities, area } = zones;
  const { observable, quality } = classify(grids.ntl, grids.qf, grids.cloud, grids.snow, national);
  if (quality !== Q_GOOD) return { row: [quality], frame: preview(grids.ntl, observable, header) };
  const [total, lit] = zoneSum(grids.ntl, observable, national, area, header.width, header.threshold);
  const provSums = [];
  const provLits = [];
  for (let p = 1; p <= header.provinces.length; p++) {
    const zone = new Uint8Array(national.length);
    let size = 0;
    let seen = 0;
    for (let i = 0; i < zone.length; i++) {
      if (province[i] !== p) continue;
      zone[i] = 1;
      size++;
      if (observable[i]) seen++;
    }
    // An unobserved province is not a blackout. Same rule as the city zones.
    if (size === 0 || seen / size < 0.5) {
      provSums.push(null);
      provLits.push(null);
    } else {
      const [s, a] = zoneSum(grids.ntl, observable, zone, area, header.width, header.threshold);
      provSums.push(s);
      provLits.push(a);
    }
  }
  const citySums = [];
  const cityLits = [];
  for (const mask of cities) {
    let cover = 0;
    let size = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      size++;
      if (observable[i]) cover++;
    }
    if (size === 0 || cover / size < 0.5) {
      citySums.push(null);
      cityLits.push(null);
    } else {
      const [s, a] = zoneSum(grids.ntl, observable, mask, area, header.width, header.threshold);
      citySums.push(s);
      cityLits.push(a);
    }
  }
  return {
    row: [quality, total, lit, provSums, provLits, citySums, cityLits],
    frame: preview(grids.ntl, observable, header),
  };
}

function preview(ntl, observable, header) {
  const factor = header.preview;
  const fh = Math.floor(header.height / factor);
  const fw = Math.floor(header.width / factor);
  const out = new Uint8Array(fh * fw);
  const cap = Math.log1p(120);
  for (let by = 0; by < fh; by++) {
    for (let bx = 0; bx < fw; bx++) {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < factor; y++) {
        const row = (by * factor + y) * header.width;
        for (let x = 0; x < factor; x++) {
          const i = row + bx * factor + x;
          if (!observable[i] || !(ntl[i] > -100)) continue;
          sum += Math.max(0, ntl[i]);
          n++;
        }
      }
      if (!n) continue;
      out[by * fw + bx] = Math.max(0, Math.min(255, Math.round((Math.log1p(sum / n) / cap) * 255)));
    }
  }
  return { width: fw, height: fh, pixels: out };
}

function pngGray({ width, height, pixels }) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const idat = deflateSync(raw);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    const crc = Buffer.from(type);
    const crc32 = crc32buf(Buffer.concat([crc, data]));
    out.writeInt32BE(crc32, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function crc32buf(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return ~c;
}

function readJson(file) {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

function ymd(iso) {
  return iso.replaceAll("-", "");
}

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function codeOf(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const doy = Math.floor((d.getTime() - start) / 86400000) + 1;
  return `A${d.getUTCFullYear()}${String(doy).padStart(3, "0")}`;
}

async function blobGet(pathname) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  const { get } = await import("@vercel/blob");
  const result = await get(pathname, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const buf = Buffer.from(await new Response(result.stream).arrayBuffer());
  return buf;
}

async function blobPut(pathname, body, contentType) {
  if (!process.env.BLOB_READ_WRITE_TOKEN || dry) return false;
  const { put } = await import("@vercel/blob");
  await put(pathname, body, { access: "private", allowOverwrite: true, contentType });
  return true;
}

async function loadYear(year) {
  const disk = readJson(path.join(outDir, "y", `${year}.json`));
  const remote = await blobGet(`prk/y/${year}.json`);
  const blobDoc = remote ? JSON.parse(remote.toString()) : null;
  if (!disk) return blobDoc;
  if (!blobDoc) return disk;
  const byDate = new Map();
  for (const row of disk.days) byDate.set(row[0], row);
  for (const row of blobDoc.days) byDate.set(row[0], row);
  disk.days = [...byDate.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return disk;
}

function writeLocal(file, body) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const token = (process.env.EARTHDATA_TOKEN || "").trim();
  if (!token) {
    log("EARTHDATA_TOKEN is not set. No VNP46A2 night was fetched. The GIBS annual index remains the fallback.");
    console.log(JSON.stringify({ ok: false, source: "GIBS", fetched: false }));
    return;
  }
  const zones = loadZones();
  const index = readJson(path.join(outDir, "index.json"));
  const blobIndexBuf = await blobGet("prk/index.json");
  const blobIndex = blobIndexBuf ? JSON.parse(blobIndexBuf.toString()) : null;
  const end = [index?.coverage?.end, blobIndex?.coverage?.end].filter(Boolean).sort().at(-1) ?? null;
  const target = dateFlag || (end ? addDays(end, 1) : "2012-01-19");
  const windowEnd = dateFlag || addDays(target, 6);
  const granules = await cmr(target, windowEnd);
  const wanted = [];
  if (dateFlag) wanted.push(dateFlag);
  else {
    let cursor = target;
    while (cursor <= windowEnd && wanted.length < 2) {
      if (granules.has(codeOf(cursor))) wanted.push(cursor);
      cursor = addDays(cursor, 1);
    }
  }
  if (!wanted.length) {
    log(`no new granules after ${end ?? "the start"}`);
    console.log(JSON.stringify({ ok: true, source: "VNP46A2", fetched: false, coverageEnd: end }));
    return;
  }
  const saved = [];
  for (const iso of wanted) {
    const slot = granules.get(codeOf(iso));
    if (!slot) {
      log(`${iso} not in CMR`);
      continue;
    }
    const paths = {};
    for (const [tile, item] of slot) paths[tile] = await download(item.href, item.name, token);
    const grids = await mosaic(paths, zones);
    const { row, frame } = score(grids, zones);
    const full = [iso, ...row];
    if (row[0] === Q_GOOD) log(`${iso} good sum ${row[1]} lit ${row[2]}`);
    else log(`${iso} flag ${row[0]}`);
    if (!dry) {
      const year = Number(iso.slice(0, 4));
      const doc = (await loadYear(year)) ?? {
        source: "VNP46A2",
        year,
        threshold: zones.header.threshold,
        unit: "nW/cm²/sr",
        provinces: zones.header.provinces.map((p) => p.id),
        cities: zones.header.cities.map((c) => c.id),
        days: [],
      };
      const fresh = !doc.days.some((r) => r[0] === iso);
      doc.days = doc.days.filter((r) => r[0] !== iso);
      doc.days.push(full);
      doc.days.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const body = JSON.stringify(doc);
      const png = pngGray(frame);
      const disk = writeLocal(path.join(outDir, "y", `${year}.json`), body);
      writeLocal(path.join(outDir, "n", `${ymd(iso)}.png`), png);
      const stored = await blobPut(`prk/y/${year}.json`, body, "application/json");
      await blobPut(`prk/n/${ymd(iso)}.png`, png, "image/png");
      saved.push({ date: iso, quality: row[0], sum: row[1] ?? null, disk, blob: stored, fresh });
    } else {
      saved.push({ date: iso, quality: row[0], sum: row[1] ?? null, lit: row[2] ?? null, dry: true });
    }
  }
  if (!dry && saved.length) {
    const base = blobIndex || index;
    if (base) {
      const names = ["good", "poor", "cloud", "snow", "missing"];
      for (const night of saved) {
        if (!night.fresh) continue;
        base.coverage[names[night.quality]] = (base.coverage[names[night.quality]] ?? 0) + 1;
        base.coverage.nights += 1;
        if (!base.coverage.start || night.date < base.coverage.start) base.coverage.start = night.date;
        if (!base.coverage.end || night.date > base.coverage.end) base.coverage.end = night.date;
      }
      const text = JSON.stringify(base);
      writeLocal(path.join(outDir, "index.json"), text);
      await blobPut("prk/index.json", text, "application/json");
    }
  }
  console.log(JSON.stringify({ ok: true, source: "VNP46A2", fetched: saved.length > 0, nights: saved }));
}

main().catch((err) => {
  log(`failed ${err.name}: ${err.message}`);
  process.exitCode = 1;
});
