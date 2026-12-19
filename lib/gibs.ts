/** NASA GIBS WMS helpers. Imagery is public and sends Access-Control-Allow-Origin: *. */

export const GAP_LAYER = "VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance";
export const MARBLE_LAYER = "VIIRS_Black_Marble";
export const SEASONS: [number, number][] = [
  [3, 21],
  [6, 21],
  [9, 21],
  [12, 21],
];

export function gibsMapUrl(opts: {
  layer: string;
  date: string;
  bbox: [number, number, number, number];
  width: number;
  height: number;
}): string {
  const [west, south, east, north] = opts.bbox;
  const q = new URLSearchParams({
    SERVICE: "WMS",
    REQUEST: "GetMap",
    VERSION: "1.1.1",
    LAYERS: opts.layer,
    STYLES: "",
    FORMAT: "image/png",
    TRANSPARENT: "FALSE",
    SRS: "EPSG:4326",
    BBOX: `${west},${south},${east},${north}`,
    WIDTH: String(opts.width),
    HEIGHT: String(opts.height),
    TIME: opts.date,
  });
  return `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?${q.toString()}`;
}

/** Deterministic pixel size so repeat views hit the browser cache. */
export function framePixels(frame: [number, number, number, number]): [number, number] {
  const sx = Math.max(0.2, frame[2] - frame[0]);
  const sy = Math.max(0.2, frame[3] - frame[1]);
  // About 0.006° per pixel, capped so a near-global frame stays a single request.
  let w = Math.round(Math.min(4096, Math.max(480, sx / 0.006)));
  let h = Math.round(w * (sy / sx));
  if (h > 3200) {
    h = 3200;
    w = Math.round(h * (sx / sy));
  }
  if (h < 180) {
    h = 180;
    w = Math.max(180, Math.round(h * (sx / sy)));
  }
  return [Math.min(w, 4096), Math.min(Math.max(h, 160), 3200)];
}

export function isoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year) return null;
  return d.toISOString().slice(0, 10);
}
