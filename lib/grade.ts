import type { Grade } from "./types";

export function ramp(t: number, stops: number[][]): [number, number, number] {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    const hi = i === stops.length - 2 ? b[0] + 1e-4 : b[0];
    if (x >= a[0] && x < hi) {
      const u = (x - a[0]) / (b[0] - a[0] || 1);
      return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

/** Grade a grayscale raster (0–255) into sodium RGB. Alpha is 0 below the threshold. */
export function gradeLuminance(
  luminance: Float32Array,
  bg: number,
  grade: Grade,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(luminance.length * 4);
  const { threshold, gain, gamma, floor, stops } = grade;
  for (let i = 0; i < luminance.length; i++) {
    const d = luminance[i] - bg;
    const o = i * 4;
    if (!(d >= threshold)) {
      out[o + 3] = 0;
      continue;
    }
    const x = Math.min(1, (d - threshold) / gain);
    const t = floor + (1 - floor) * Math.pow(x, gamma);
    const [r, g, b] = ramp(t, stops);
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = 255;
  }
  return out;
}
