import { gradeLuminance } from "./grade";
import { GAP_LAYER, MARBLE_LAYER, SEASONS, framePixels, gibsMapUrl, isoDate } from "./gibs";
import type { Grade } from "./types";

const cache = new Map<string, HTMLCanvasElement>();

function loadImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const onAbort = () => {
      img.src = "";
      reject(new DOMException("aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    img.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(img);
    };
    img.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("image"));
    };
    img.src = url;
  });
}

async function loadSeason(
  layer: string,
  date: string,
  frame: [number, number, number, number],
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const [y, m, d] = date.split("-").map(Number);
  for (const delta of [0, 1, -1, 2, -2, 3, -3]) {
    const iso = isoDate(y, m, d + delta);
    if (!iso) continue;
    const url = gibsMapUrl({ layer, date: iso, bbox: frame, width, height });
    try {
      return await loadImage(url, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  throw new Error(`no image ${date}`);
}

function drawGray(img: HTMLImageElement, width: number, height: number): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d");
  ctx.drawImage(img, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4];
  return out;
}

export async function loadGradedComposite(opts: {
  year: number;
  frame: [number, number, number, number];
  grade: Grade;
  bg: number;
  signal?: AbortSignal;
}): Promise<HTMLCanvasElement> {
  const key = `c:${opts.year}:${opts.frame.join(",")}:${opts.bg}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [width, height] = framePixels(opts.frame);
  const acc = new Float32Array(width * height);
  let n = 0;
  for (const [month, day] of SEASONS) {
    const date = isoDate(opts.year, month, day);
    if (!date) continue;
    try {
      const img = await loadSeason(GAP_LAYER, date, opts.frame, width, height, opts.signal);
      const gray = drawGray(img, width, height);
      for (let i = 0; i < acc.length; i++) acc[i] += gray[i];
      n += 1;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
    }
  }
  if (n < 2) throw new Error("composite");
  for (let i = 0; i < acc.length; i++) acc[i] /= n;
  const rgba = gradeLuminance(acc, opts.bg, opts.grade);
  const pixels = new Uint8ClampedArray(rgba.length);
  pixels.set(rgba);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d");
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
  cache.set(key, canvas);
  return canvas;
}

export async function loadMarble(opts: {
  year: number;
  frame: [number, number, number, number];
  signal?: AbortSignal;
}): Promise<HTMLCanvasElement> {
  const key = `m:${opts.year}:${opts.frame.join(",")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [width, height] = framePixels(opts.frame);
  const date = `${opts.year}-01-01`;
  const img = await loadImage(
    gibsMapUrl({ layer: MARBLE_LAYER, date, bbox: opts.frame, width, height }),
    opts.signal,
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d");
  ctx.drawImage(img, 0, 0, width, height);
  cache.set(key, canvas);
  return canvas;
}

export function loadGlobeTexture(year: number, photo: boolean): Promise<HTMLImageElement> {
  const url = photo ? `/textures/nasa/${year}.jpg` : `/textures/globe/${year}.jpg`;
  return loadImage(url);
}
