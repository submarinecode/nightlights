#!/usr/bin/env python3
"""Build NightEye's static dataset from NASA GIBS and Natural Earth.

No Earthdata token is required. The quantitative series is a documented index
from the public VIIRS gap-filled DNB visualization, not calibrated nW/cm²/sr.
See README.md for the Earthdata / EOG upgrade path.

Outputs
  data/world.json
  data/regions/{ISO3}.json
  public/textures/globe/{year}.jpg
  public/textures/nasa/{2012,2016}.jpg
  public/og.png
  /tmp/nighteye-geo/*   (consumed by scripts/to-topo.mjs)

Cache (safe to delete)
  /tmp/nighteye-cache/
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import ssl
import unicodedata
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import mapping, shape
from shapely.ops import transform, unary_union
from shapely import make_valid

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get("NIGHTEYE_CACHE", "/tmp/nighteye-cache"))
GEO_OUT = Path(os.environ.get("NIGHTEYE_GEO", "/tmp/nighteye-geo"))
DATA = ROOT / "data"
PUBLIC = ROOT / "public"

LAYER = "VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance"
NASA_LAYER = "VIIRS_Black_Marble"
# Four seasonal dates. The same dates are averaged for every year.
SEASONS = [(3, 21), (6, 21), (9, 21), (12, 21)]
YEARS = list(range(2012, 2026))  # complete years; 2026 is still in progress
GRID_W, GRID_H = 8192, 4096
# DN above that year's ocean-median background. Conservative so desert airglow
# and the gray land floor of the 8-bit stretch are not counted as lights.
THRESHOLD = 30.0
GLOBE_W, GLOBE_H = 4096, 2048

NE_ADMIN0 = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson"
# 10m, not 50m: the 50m admin-1 extract only keeps a few large countries.
NE_ADMIN1 = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson"
WB_POP = "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?date=2012:2025&format=json&per_page=20000"

# World Bank ISO3 -> Natural Earth ADM0_A3 when they differ.
WB_TO_NE = {
    "XKX": "KOS",
    "ROM": "ROU",
    "ZAR": "COD",
}

UA = "NightEye/1.0 (nighttime-lights research; https://nighteye.matthewlizak.pl)"

# Fixed display curve so years are comparable. Mirrored in lib/grade.ts defaults
# and written into world.json so the client uses these exact numbers.
GRADE = {
    "threshold": THRESHOLD,
    "gain": 150.0,
    "gamma": 0.62,
    "floor": 0.16,
    "stops": [
        [0.00, 0, 0, 0],
        [0.18, 62, 22, 8],
        [0.42, 196, 92, 32],
        [0.68, 242, 176, 96],
        [0.86, 255, 228, 196],
        [1.00, 255, 248, 242],
    ],
}


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch(url: str, dest: Path, timeout: int = 180) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1000:
        return dest
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    ctx = ssl.create_default_context()
    last = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                data = resp.read()
            if len(data) < 500:
                raise RuntimeError(f"short response {len(data)} bytes")
            # GIBS sometimes returns an HTML error with status 200.
            head = data[:80].lstrip().lower()
            if head.startswith(b"<!doctype") or head.startswith(b"<html") or head.startswith(b"<?xml"):
                raise RuntimeError("got HTML/XML instead of payload")
            tmp.write_bytes(data)
            tmp.replace(dest)
            return dest
        except Exception as exc:  # noqa: BLE001
            last = exc
            log(f"  retry {attempt + 1} {dest.name}: {exc}")
    raise RuntimeError(f"failed {url}: {last}")


def gibs_url(layer: str, date: str, bbox, width: int, height: int, fmt: str = "image/png") -> str:
    west, south, east, north = bbox
    q = urllib.parse.urlencode(
        {
            "SERVICE": "WMS",
            "REQUEST": "GetMap",
            "VERSION": "1.1.1",
            "LAYERS": layer,
            "STYLES": "",
            "FORMAT": fmt,
            "TRANSPARENT": "FALSE",
            "SRS": "EPSG:4326",
            "BBOX": f"{west},{south},{east},{north}",
            "WIDTH": str(width),
            "HEIGHT": str(height),
            "TIME": date,
        }
    )
    return "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?" + q


def prop(p: dict, *keys):
    if not p:
        return None
    lower = {str(k).lower(): v for k, v in p.items()}
    for k in keys:
        v = p.get(k, lower.get(k.lower()))
        if v not in (None, "", "-99", -99):
            return v
    return None


def slug(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").upper()
    return text[:48] or "X"


def load_geojson(url: str, name: str) -> dict:
    dest = CACHE / "ne" / name
    log(f"boundaries {name}")
    fetch(url, dest, timeout=180)
    with dest.open() as f:
        return json.load(f)


def prep_geom(geom):
    if geom is None or geom.is_empty:
        return None
    geom = make_valid(geom)
    if geom.is_empty:
        return None
    # Light simplify before rasterize. Finer than the 0.044° grid, so small
    # islands survive and the burn stays fast.
    if geom.area > 2:
        geom = make_valid(geom.simplify(0.015, preserve_topology=True))
    return geom if geom and not geom.is_empty else None


def display_geom(geom, tol: float):
    g = make_valid(geom.simplify(tol, preserve_topology=True))
    if g.is_empty or (geom.area > 0 and g.area < geom.area * 0.25):
        g = make_valid(geom.simplify(max(tol / 5, 0.002), preserve_topology=True))

    def rnd(x, y, z=None):
        return (round(float(x), 3), round(float(y), 3))

    g = transform(rnd, g)
    if not g.is_valid:
        g = make_valid(g)
    return g


def crosses_dateline(geom) -> bool:
    minx, _, maxx, _ = geom.bounds
    return (maxx - minx) > 180


def pad_bounds(minx, miny, maxx, maxy):
    sx, sy = max(maxx - minx, 0.2), max(maxy - miny, 0.2)
    px, py = max(0.25, sx * 0.04), max(0.25, sy * 0.04)
    west = max(-179.9, minx - px)
    east = min(179.9, maxx + px)
    south = max(-85.0, miny - py)
    north = min(85.0, maxy + py)
    if east - west < 0.4:
        mid = (east + west) / 2
        west, east = mid - 0.2, mid + 0.2
    if north - south < 0.3:
        mid = (north + south) / 2
        south, north = mid - 0.15, mid + 0.15
    return [round(west, 3), round(south, 3), round(east, 3), round(north, 3)]


def frame_of(geom, iso: str):
    """Return (frame[w,s,e,n] | None, wrap)."""
    if crosses_dateline(geom) and iso != "USA":
        return None, True
    if iso == "USA":
        minx, miny, maxx, maxy = geom.bounds
        return pad_bounds(minx, miny, maxx, maxy), False
    minx, miny, maxx, maxy = geom.bounds
    if (maxx - minx) > 150 or (maxy - miny) > 75:
        parts = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
        parts = sorted(parts, key=lambda g: g.area, reverse=True)
        minx, miny, maxx, maxy = parts[0].bounds
        for part in parts[1:]:
            x0, y0, x1, y1 = part.bounds
            if x1 < minx - 18 or x0 > maxx + 18 or y1 < miny - 12 or y0 > maxy + 12:
                continue
            minx, miny = min(minx, x0), min(miny, y0)
            maxx, maxy = max(maxx, x1), max(maxy, y1)
    return pad_bounds(minx, miny, maxx, maxy), False


def load_countries():
    fc = load_geojson(NE_ADMIN0, "admin0.geojson")
    groups: dict[str, dict] = {}
    for feat in fc["features"]:
        p = feat.get("properties") or {}
        iso = prop(p, "ADM0_A3", "ISO_A3", "adm0_a3", "iso_a3")
        if not iso or not re.fullmatch(r"[A-Z]{3}", str(iso)):
            continue
        iso = str(iso)
        try:
            geom = prep_geom(shape(feat["geometry"]))
        except Exception:
            continue
        if geom is None:
            continue
        name = prop(p, "NAME_LONG", "NAME_EN", "NAME", "ADMIN", "name") or iso
        continent = prop(p, "CONTINENT", "continent") or ""
        subregion = prop(p, "SUBREGION", "subregion") or ""
        bucket = groups.setdefault(iso, {"geoms": [], "name": str(name), "continent": str(continent), "subregion": str(subregion), "area": 0})
        bucket["geoms"].append(geom)
        if geom.area > bucket["area"]:
            bucket["area"] = geom.area
            bucket["name"] = str(name)
            bucket["continent"] = str(continent or bucket["continent"])
            bucket["subregion"] = str(subregion or bucket["subregion"])
    countries = []
    for iso, bucket in groups.items():
        geom = make_valid(unary_union(bucket["geoms"]))
        if geom.is_empty:
            continue
        frame, wrap = frame_of(geom, iso)
        pt = geom.representative_point()
        minx, miny, maxx, maxy = geom.bounds
        countries.append(
            {
                "iso3": iso,
                "name": bucket["name"],
                "continent": bucket["continent"],
                "subregion": bucket["subregion"],
                "geom": geom,
                "frame": frame,
                "wrap": wrap,
                "centroid": [round(float(pt.x), 3), round(float(pt.y), 3)],
                "bounds": [round(minx, 3), round(miny, 3), round(maxx, 3), round(maxy, 3)],
            }
        )
    countries.sort(key=lambda c: c["iso3"])
    log(f"countries {len(countries)} wrap {sum(1 for c in countries if c['wrap'])}")
    return countries


def load_admin1(countries):
    iso_set = {c["iso3"] for c in countries}
    fc = load_geojson(NE_ADMIN1, "admin1.geojson")
    admins = []
    seen: dict[str, set] = {}
    for feat in fc["features"]:
        p = feat.get("properties") or {}
        iso = prop(p, "adm0_a3", "ADM0_A3", "iso_a3", "ISO_A3")
        if not iso or str(iso) not in iso_set:
            continue
        iso = str(iso)
        name = prop(p, "name", "NAME", "name_en", "NAME_EN") or "Unnamed"
        code = prop(p, "iso_3166_2", "ISO_3166_2")
        if not code:
            postal = prop(p, "postal", "POSTAL")
            code = f"{iso}-{postal}" if postal else f"{iso}-{slug(str(name))}"
        code = str(code).upper().replace(" ", "")
        used = seen.setdefault(iso, set())
        base = code
        n = 2
        while code in used:
            code = f"{base}-{n}"
            n += 1
        used.add(code)
        try:
            geom = prep_geom(shape(feat["geometry"]))
        except Exception:
            continue
        if geom is None:
            continue
        admins.append({"id": code, "name": str(name), "iso3": iso, "geom": geom})
    log(f"admin-1 units {len(admins)}")
    return admins


def rasterize_masks(countries, admins):
    mask_path = CACHE / "masks.npz"
    meta_path = CACHE / "geom_meta.json"
    if mask_path.exists() and meta_path.exists():
        log("reusing cached masks")
        z = np.load(mask_path)
        meta = json.loads(meta_path.read_text())
        return z["country"], z["admin"], meta

    from rasterio.features import rasterize
    from rasterio.transform import from_bounds

    log("rasterizing countries and admin-1…")
    transform_aff = from_bounds(-180, -90, 180, 90, GRID_W, GRID_H)
    country_shapes = [(c["geom"], i + 1) for i, c in enumerate(countries)]
    country_id = rasterize(
        country_shapes,
        out_shape=(GRID_H, GRID_W),
        transform=transform_aff,
        fill=0,
        dtype="uint16",
        all_touched=False,
    )
    # Give tiny countries a pixel if the center test missed them.
    missing = [i for i in range(1, len(countries) + 1) if not np.any(country_id == i)]
    if missing:
        extra_shapes = [(countries[i - 1]["geom"], i) for i in missing]
        extra = rasterize(
            extra_shapes,
            out_shape=(GRID_H, GRID_W),
            transform=transform_aff,
            fill=0,
            dtype="uint16",
            all_touched=True,
        )
        hole = (country_id == 0) & (extra != 0)
        country_id[hole] = extra[hole]
        log(f"  all-touched fill for {len(missing)} small countries, still missing {sum(1 for i in missing if not np.any(country_id == i))}")

    admin_shapes = [(a["geom"], i + 1) for i, a in enumerate(admins)]
    admin_id = rasterize(
        admin_shapes,
        out_shape=(GRID_H, GRID_W),
        transform=transform_aff,
        fill=0,
        dtype="uint16",
        all_touched=False,
    ) if admin_shapes else np.zeros((GRID_H, GRID_W), np.uint16)

    # Sanity: Kansas is the United States, central India is India, (0,0) is ocean.
    def at(lon, lat):
        col = int((lon + 180) / 360 * GRID_W)
        row = int((90 - lat) / 180 * GRID_H)
        col = min(max(col, 0), GRID_W - 1)
        row = min(max(row, 0), GRID_H - 1)
        return int(country_id[row, col])

    iso_of = {i + 1: c["iso3"] for i, c in enumerate(countries)}
    kansas, delhi, gulf = at(-98.5, 38.5), at(78.5, 22.5), at(0.0, 0.0)
    log(f"  grid check Kansas={iso_of.get(kansas)} India={iso_of.get(delhi)} Gulf={iso_of.get(gulf, 'ocean' if gulf == 0 else gulf)}")
    if iso_of.get(kansas) != "USA" or iso_of.get(delhi) != "IND" or gulf != 0:
        raise SystemExit("raster grid is not aligned with Natural Earth; refusing to compute stats")

    meta = {
        "countries": [
            {
                "iso3": c["iso3"],
                "name": c["name"],
                "continent": c["continent"],
                "subregion": c["subregion"],
                "frame": c["frame"],
                "wrap": c["wrap"],
                "centroid": c["centroid"],
                "bounds": c["bounds"],
            }
            for c in countries
        ],
        "admins": [{"id": a["id"], "name": a["name"], "iso3": a["iso3"]} for a in admins],
    }
    CACHE.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(mask_path, country=country_id, admin=admin_id)
    meta_path.write_text(json.dumps(meta))
    return country_id, admin_id, meta


def season_paths(year: int) -> list[tuple[str, Path]]:
    """Return (actual ISO date, path) for each season, downloading as needed."""
    out = []
    for month, day in SEASONS:
        nominal = f"{year}-{month:02d}-{day:02d}"
        dest = CACHE / "gibs" / str(year) / f"{month:02d}{day:02d}.png"
        if dest.exists() and dest.stat().st_size > 5000 and open(dest, "rb").read(8) == b"\x89PNG\r\n\x1a\n":
            out.append((nominal, dest))
            continue
        got = False
        for delta in (0, 1, -1, 2, -2, 3, -3, 4, -4):
            dd = day + delta
            # Stay inside the same month when we can; allow month spill only via date math.
            try:
                import datetime as _dt

                d = _dt.date(year, month, day) + _dt.timedelta(days=delta)
            except ValueError:
                continue
            if d.year != year:
                continue
            date = d.isoformat()
            url = gibs_url(LAYER, date, (-180, -90, 180, 90), GRID_W, GRID_H)
            try:
                fetch(url, dest, timeout=180)
                if dest.exists() and open(dest, "rb").read(8) == b"\x89PNG\r\n\x1a\n":
                    out.append((date, dest))
                    got = True
                    if date != nominal:
                        log(f"  {nominal} -> {date}")
                    break
            except Exception as exc:  # noqa: BLE001
                log(f"  miss {date}: {exc}")
                if dest.exists():
                    dest.unlink()
        if not got:
            log(f"  no image for {nominal}")
    return out


def read_luminance(path: Path) -> np.ndarray:
    im = Image.open(path)
    arr = np.asarray(im)
    if arr.ndim == 2:
        L = arr.astype(np.float32)
        return L
    rgb = arr[..., :3].astype(np.float32)
    # The gap-filled layer is grayscale; R is enough. Fall back to luma if not.
    if np.max(np.abs(rgb[..., 0] - rgb[..., 1])) > 2:
        L = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
    else:
        L = rgb[..., 0]
    if arr.shape[-1] == 4:
        alpha = arr[..., 3]
        L = np.where(alpha < 16, np.nan, L)
    if L.shape != (GRID_H, GRID_W):
        im2 = im.convert("L").resize((GRID_W, GRID_H), Image.BILINEAR)
        L = np.asarray(im2).astype(np.float32)
        log(f"  resized {path.name} {arr.shape} -> {(GRID_H, GRID_W)}")
    return L


def annual_mean(year: int) -> tuple[np.ndarray, list[str]] | None:
    npy = CACHE / "annual" / f"{year}.npy"
    dates_path = CACHE / "annual" / f"{year}.json"
    if npy.exists() and dates_path.exists():
        dates = json.loads(dates_path.read_text())["dates"]
        if len(dates) >= 3:
            return np.load(npy), dates
    found = season_paths(year)
    if len(found) < 3:
        log(f"{year}: only {len(found)} dates, skipping year")
        return None
    acc = np.zeros((GRID_H, GRID_W), np.float32)
    cnt = np.zeros((GRID_H, GRID_W), np.uint8)
    # Decode serially so four 128MB rasters are not live at once.
    # Downloads already finished inside season_paths (parallel below).
    for date, path in found:
        L = read_luminance(path)
        m = np.isfinite(L)
        acc[m] += L[m]
        cnt[m] += 1
        del L
    mean = np.zeros((GRID_H, GRID_W), np.float32)
    np.divide(acc, cnt, out=mean, where=cnt > 0)
    (CACHE / "annual").mkdir(parents=True, exist_ok=True)
    np.save(npy, mean.astype(np.float16))
    dates = [d for d, _ in found]
    dates_path.write_text(json.dumps({"dates": dates}))
    log(f"{year}: mean of {dates}")
    return mean, dates


def download_year_parallel(year: int) -> None:
    """Warm the cache for one year with a small thread pool."""
    import datetime as _dt

    jobs = []
    for month, day in SEASONS:
        dest = CACHE / "gibs" / str(year) / f"{month:02d}{day:02d}.png"
        if dest.exists() and dest.stat().st_size > 5000:
            continue
        # Try the nominal date first; fallbacks happen in season_paths if this fails.
        d = _dt.date(year, month, day)
        url = gibs_url(LAYER, d.isoformat(), (-180, -90, 180, 90), GRID_W, GRID_H)
        jobs.append((url, dest))

    if not jobs:
        return

    def _one(job):
        url, dest = job
        try:
            fetch(url, dest, timeout=180)
        except Exception as exc:  # noqa: BLE001
            log(f"  parallel miss {dest.name}: {exc}")
            if dest.exists() and dest.stat().st_size < 5000:
                dest.unlink(missing_ok=True)

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(_one, jobs))


def ocean_background(L: np.ndarray, country_id: np.ndarray) -> float:
    dlat = 180 / GRID_H
    lat = 90 - (np.arange(GRID_H) + 0.5) * dlat
    band = (lat > -50) & (lat < 50)
    ocean = (country_id == 0) & band[:, None]
    vals = L[ocean]
    vals = vals[np.isfinite(vals)]
    pos = vals[vals > 1]
    use = pos if pos.size > 5000 else vals
    if use.size == 0:
        return 0.0
    return float(np.median(use))


def area_rows() -> np.ndarray:
    dlat = 180 / GRID_H
    dlon = 360 / GRID_W
    lat = 90 - (np.arange(GRID_H) + 0.5) * dlat
    # km² of one cell. Cosine handles the smaller ground area toward the poles.
    return (111.319490793 * dlat) * (111.319490793 * dlon * np.cos(np.deg2rad(lat))).astype(np.float64)


def zonal(ids: np.ndarray, D: np.ndarray, lit: np.ndarray, area: np.ndarray, n_ids: int):
    """Bincount light sum and lit area. ids are uint16, 0 is background."""
    flat_id = ids.ravel()
    area2 = np.repeat(area[:, None], GRID_W, axis=1)
    d_lit = np.where(lit, D, 0.0).astype(np.float64) * area2
    lit_area = np.where(lit, area2, 0.0)
    # Chunk to keep the peak lower.
    sum_light = np.zeros(n_ids, np.float64)
    sum_lit = np.zeros(n_ids, np.float64)
    sum_land = np.zeros(n_ids, np.float64)
    sum_n = np.zeros(n_ids, np.int64)
    step = 512
    for r0 in range(0, GRID_H, step):
        r1 = min(GRID_H, r0 + step)
        sl = slice(r0 * GRID_W, r1 * GRID_W)
        fid = flat_id[sl]
        sum_light += np.bincount(fid, weights=d_lit[r0:r1].ravel(), minlength=n_ids)
        sum_lit += np.bincount(fid, weights=lit_area[r0:r1].ravel(), minlength=n_ids)
        sum_land += np.bincount(fid, weights=area2[r0:r1].ravel(), minlength=n_ids)
        sum_n += np.bincount(fid, minlength=n_ids)
    return sum_light, sum_lit, sum_land, sum_n


def tonemap_image(L: np.ndarray, bg: float, land: np.ndarray | None) -> np.ndarray:
    """Colorize to sodium lights. land mask optional (globe only)."""
    D = L - bg
    t = np.zeros(L.shape, np.float32)
    mask = D >= THRESHOLD
    x = np.clip((D[mask] - THRESHOLD) / GRADE["gain"], 0, 1)
    t[mask] = GRADE["floor"] + (1 - GRADE["floor"]) * np.power(x, GRADE["gamma"])
    stops = np.array(GRADE["stops"], np.float32)
    # Interpolate the ramp.
    rgb = np.zeros(L.shape + (3,), np.float32)
    for i in range(len(stops) - 1):
        a, b = stops[i], stops[i + 1]
        w = np.clip((t - a[0]) / max(b[0] - a[0], 1e-6), 0, 1)
        band = (t >= a[0]) & (t <= b[0] if i < len(stops) - 2 else t <= b[0] + 1)
        for c in range(3):
            rgb[..., c] = np.where(band, a[c + 1] + (b[c + 1] - a[c + 1]) * w, rgb[..., c])
    out = np.zeros_like(rgb)
    if land is not None:
        out[:] = (7, 9, 14)
        out[land] = (16, 18, 24)
        # Screen blend so black lights leave the land tint alone.
        light = np.clip(rgb, 0, 255)
        base = out
        out = 255 - ((255 - base) * (255 - light) / 255.0)
    else:
        out = rgb
    return np.clip(out, 0, 255).astype(np.uint8)


def write_globe(year: int, rgb: np.ndarray) -> None:
    im = Image.fromarray(rgb, "RGB")
    im = im.resize((GLOBE_W, GLOBE_H), Image.Resampling.BOX)
    dest = PUBLIC / "textures" / "globe" / f"{year}.jpg"
    dest.parent.mkdir(parents=True, exist_ok=True)
    im.save(dest, "JPEG", quality=82, optimize=True, progressive=True)
    log(f"  globe {dest.name} {dest.stat().st_size // 1024}KB")


def load_population(countries) -> dict[str, dict[str, int]]:
    dest = CACHE / "wb_pop.json"
    log("World Bank population SP.POP.TOTL")
    try:
        fetch(WB_POP, dest, timeout=120)
        payload = json.loads(dest.read_text())
    except Exception as exc:  # noqa: BLE001
        log(f"  population fetch failed: {exc}")
        return {}
    rows = payload[1] if isinstance(payload, list) and len(payload) > 1 else []
    iso_set = {c["iso3"] for c in countries}
    out: dict[str, dict[str, int]] = {}
    for row in rows:
        code = (row.get("countryiso3code") or "").upper()
        code = WB_TO_NE.get(code, code)
        if code not in iso_set:
            continue
        year = row.get("date")
        value = row.get("value")
        if year and value:
            out.setdefault(code, {})[str(year)] = int(value)
    log(f"  population for {len(out)} countries")
    return out


def write_display_geoms(countries, admins):
    GEO_OUT.mkdir(parents=True, exist_ok=True)
    (GEO_OUT / "admin1").mkdir(parents=True, exist_ok=True)
    features = []
    by_iso_admins: dict[str, list] = {}
    for a in admins:
        by_iso_admins.setdefault(a["iso3"], []).append(a)
    for c in countries:
        minx, miny, maxx, maxy = c["geom"].bounds
        span = max(maxx - minx, maxy - miny, 1)
        globe = display_geom(c["geom"], 0.05 if span > 40 else 0.03)
        features.append(
            {
                "type": "Feature",
                "properties": {"iso3": c["iso3"], "name": c["name"]},
                "geometry": mapping(globe),
            }
        )
        tol = max(0.004, min(0.035, span / 380))
        country_d = display_geom(c["geom"], tol)
        region_features = []
        for a in by_iso_admins.get(c["iso3"], []):
            g = display_geom(a["geom"], max(0.003, tol * 0.85))
            if g.is_empty:
                continue
            region_features.append(
                {
                    "type": "Feature",
                    "properties": {"id": a["id"], "name": a["name"]},
                    "geometry": mapping(g),
                }
            )
        payload = {
            "country": {
                "type": "Feature",
                "properties": {"iso3": c["iso3"], "name": c["name"]},
                "geometry": mapping(country_d),
            },
            "regions": {"type": "FeatureCollection", "features": region_features},
        }
        (GEO_OUT / "admin1" / f"{c['iso3']}.json").write_text(json.dumps(payload, separators=(",", ":")))
    (GEO_OUT / "countries.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":"))
    )
    log(f"display geometries → {GEO_OUT}")


def sample_city(L, lon, lat) -> float:
    col = int((lon + 180) / 360 * GRID_W) % GRID_W
    row = int((90 - lat) / 180 * GRID_H) % GRID_H
    return float(L[row, col])


def download_nasa():
    dest_dir = PUBLIC / "textures" / "nasa"
    dest_dir.mkdir(parents=True, exist_ok=True)
    for year, date in ((2012, "2012-01-01"), (2016, "2016-01-01")):
        dest = dest_dir / f"{year}.jpg"
        if dest.exists() and dest.stat().st_size > 50_000:
            continue
        url = gibs_url(NASA_LAYER, date, (-180, -90, 180, 90), 4096, 2048, fmt="image/jpeg")
        tmp = CACHE / "nasa" / f"{year}.jpg"
        log(f"NASA Black Marble {year}")
        try:
            fetch(url, tmp, timeout=180)
            im = Image.open(tmp).convert("RGB")
            im.save(dest, "JPEG", quality=84, optimize=True, progressive=True)
        except Exception as exc:  # noqa: BLE001
            log(f"  NASA {year} failed: {exc}")


def write_og(latest_year: int) -> None:
    globe = PUBLIC / "textures" / "globe" / f"{latest_year}.jpg"
    canvas = Image.new("RGB", (1200, 630), (8, 9, 11))
    if globe.exists():
        g = Image.open(globe).convert("RGB")
        # A wide crop of the night side, dimmed.
        crop = g.crop((900, 280, 3200, 1500)).resize((1200, 630), Image.Resampling.LANCZOS)
        arr = (np.asarray(crop).astype(np.float32) * 0.55).astype(np.uint8)
        canvas = Image.fromarray(arr, "RGB")
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, 1200, 630), outline=None)
    # Vignette
    vig = Image.new("RGB", (1200, 630), (8, 9, 11))
    canvas = Image.blend(canvas, vig, 0.35)
    draw = ImageDraw.Draw(canvas)
    draw.line((72, 250, 420, 250), fill=(231, 161, 90), width=2)
    try:
        font_l = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 92)
        font_s = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 22)
    except Exception:
        font_l = ImageFont.load_default()
        font_s = font_l
    draw.text((72, 270), "NightEye", fill=(236, 231, 223), font=font_l)
    draw.text((76, 390), "Nighttime lights of every country, tracked year by year.", fill=(180, 170, 156), font=font_s)
    out = PUBLIC / "og.png"
    canvas.save(out, "PNG", optimize=True)
    log(f"og {out.stat().st_size // 1024}KB")


def main() -> None:
    global THRESHOLD
    parser = argparse.ArgumentParser()
    parser.add_argument("--from-cache", action="store_true", help="reuse annual means and masks if present")
    parser.add_argument("--threshold", type=float, default=THRESHOLD)
    args = parser.parse_args()
    THRESHOLD = args.threshold
    GRADE["threshold"] = THRESHOLD

    CACHE.mkdir(parents=True, exist_ok=True)
    countries = load_countries()
    admins = load_admin1(countries)
    country_id, admin_id, meta = rasterize_masks(countries, admins)
    # meta from cache may be the source of names; prefer live countries if we just built them.
    if len(meta["countries"]) != len(countries):
        raise SystemExit("mask cache does not match current countries; delete /tmp/nighteye-cache/masks.npz")

    pop = load_population(countries)
    area = area_rows()
    n_c = len(countries) + 1
    n_a = len(admins) + 1

    per_country = [
        {
            "iso3": c["iso3"],
            "sum": [],
            "lit": [],
            "land": None,
            "pixels": None,
        }
        for c in countries
    ]
    per_admin = [{"sum": [], "lit": [], "land": None, "pixels": None} for _ in admins]
    globals_ = {"sum": [], "lit": [], "land": None, "pop": [], "sumWithPop": []}
    backgrounds = {}
    used_dates = {}
    good_years = []

    for year in YEARS:
        log(f"=== {year} ===")
        if not args.from_cache:
            download_year_parallel(year)
        got = annual_mean(year)
        if got is None:
            continue
        L16, dates = got
        L = L16.astype(np.float32)
        bg = ocean_background(L, country_id)
        backgrounds[str(year)] = round(bg, 2)
        used_dates[str(year)] = dates
        D = np.clip(L - bg, 0, None)
        lit = D >= THRESHOLD
        log(
            f"  bg {bg:.1f}  nyc {sample_city(L,-74,40.7):.0f}  london {sample_city(L,-0.12,51.5):.0f}"
            f"  delhi {sample_city(L,77.2,28.6):.0f}  lagos {sample_city(L,3.4,6.5):.0f}"
            f"  kyiv {sample_city(L,30.5,50.45):.0f}  sahara {sample_city(L,8,22):.0f}"
        )
        cs, cl, cland, cn = zonal(country_id, D, lit, area, n_c)
        as_, al, aland, an = zonal(admin_id, D, lit, area, n_a)
        good_years.append(year)
        g_sum = g_lit = g_land = 0.0
        g_pop = 0
        g_sum_pop = 0.0
        for i, c in enumerate(countries):
            slot = per_country[i]
            slot["sum"].append(int(round(cs[i + 1])))
            slot["lit"].append(int(round(cl[i + 1])))
            if slot["land"] is None:
                slot["land"] = int(round(cland[i + 1]))
                slot["pixels"] = int(cn[i + 1])
            g_sum += cs[i + 1]
            g_lit += cl[i + 1]
            g_land += cland[i + 1]
            p = pop.get(c["iso3"], {}).get(str(year))
            if p:
                g_pop += p
                g_sum_pop += cs[i + 1]
        globals_["sum"].append(int(round(g_sum)))
        globals_["lit"].append(int(round(g_lit)))
        if globals_["land"] is None:
            globals_["land"] = int(round(g_land))
        globals_["pop"].append(g_pop)
        globals_["sumWithPop"].append(int(round(g_sum_pop)))
        for i in range(len(admins)):
            slot = per_admin[i]
            slot["sum"].append(int(round(as_[i + 1])))
            slot["lit"].append(int(round(al[i + 1])))
            if slot["land"] is None:
                slot["land"] = int(round(aland[i + 1]))
                slot["pixels"] = int(an[i + 1])
        land = country_id != 0
        rgb = tonemap_image(L, bg, land)
        write_globe(year, rgb)
        del L, D, lit, rgb

    if len(good_years) < 2:
        raise SystemExit("not enough years of imagery")

    # Region movers across the full span.
    def pct(a, b):
        if a is None or b is None or a < 80:
            return None
        return (b - a) / a * 100

    movers_up, movers_down = [], []
    name_of = {c["iso3"]: c["name"] for c in countries}
    for i, a in enumerate(admins):
        slot = per_admin[i]
        # High latitudes swing with aurora and snow. Keep the globe, drop them from the leaderboard.
        lat = a["geom"].representative_point().y
        if lat > 60 or lat < -55:
            continue
        if not slot["pixels"] or slot["pixels"] < 40 or (slot["land"] or 0) < 3000:
            continue
        start, end = slot["sum"][0], slot["sum"][-1]
        if start < 15000:
            continue
        p = pct(start, end)
        if p is None:
            continue
        row = {
            "iso3": a["iso3"],
            "id": a["id"],
            "name": a["name"],
            "country": name_of.get(a["iso3"], a["iso3"]),
            "pct": round(p, 1),
            "a": start,
            "b": end,
        }
        movers_up.append(row)
        movers_down.append(row)
    movers_up.sort(key=lambda r: r["pct"], reverse=True)
    movers_down.sort(key=lambda r: r["pct"])

    countries_out = []
    for i, c in enumerate(countries):
        slot = per_country[i]
        pixels = slot["pixels"] or 0
        series_pop = [pop.get(c["iso3"], {}).get(str(y)) for y in good_years]
        countries_out.append(
            {
                "iso3": c["iso3"],
                "name": c["name"],
                "continent": c["continent"],
                "subregion": c["subregion"],
                "centroid": c["centroid"],
                "frame": c["frame"],
                "wrap": c["wrap"],
                "bounds": c["bounds"],
                "pixels": pixels,
                "low": bool(pixels < 20),
                "land": slot["land"] or 0,
                "pop": series_pop,
                "sum": slot["sum"],
                "lit": slot["lit"],
            }
        )

    world = {
        "product": "NightEye",
        "years": good_years,
        "method": {
            "layer": LAYER,
            "service": "NASA GIBS WMS, EPSG:4326, no authentication",
            "seasons": ["03-21", "06-21", "09-21", "12-21"],
            "datesUsed": used_dates,
            "grid": {"width": GRID_W, "height": GRID_H, "degrees": 360 / GRID_W},
            "background": "Median DN of ocean pixels between 50°S and 50°N, subtracted per year.",
            "thresholdDn": THRESHOLD,
            "lightSum": "Sum of (DN − background) × pixel area in km², for pixels at or above the threshold.",
            "litArea": "Ground area of those pixels, km².",
            "unit": "DN·km² on the GIBS 8-bit rendering. Not calibrated radiance.",
            "population": "World Bank indicator SP.POP.TOTL (CC BY 4.0). Null where the Bank does not publish a figure.",
            "borders": "Natural Earth public domain: 1:50m admin-0 countries and 1:10m admin-1 states and provinces.",
            "nasaPhotographs": "VIIRS_Black_Marble color composites dated 2012-01-01 and 2016-01-01.",
            "caveat": "The brightest city cores clip at DN 255, so growth inside already-saturated centers is understated. High latitudes can still include aurora or snow. This is not a substitute for VNP46A4 or EOG VNL calibrated radiance.",
            "grade": GRADE,
            "backgrounds": backgrounds,
            "moverRule": "Admin-1 units with at least 40 sampled pixels, 3,000 km² of sampled land, a starting light sum of at least 15,000, and a representative latitude between 55°S and 60°N. Higher latitudes are omitted because aurora and snow move the index more than cities do.",
        },
        "global": globals_,
        "countries": countries_out,
        "regionMovers": {"brightening": movers_up[:8], "dimming": movers_down[:8]},
    }
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / "world.json").write_text(json.dumps(world, separators=(",", ":")))
    log(f"world.json { (DATA / 'world.json').stat().st_size // 1024 }KB")

    reg_dir = DATA / "regions"
    reg_dir.mkdir(parents=True, exist_ok=True)
    by_iso: dict[str, list] = {}
    for i, a in enumerate(admins):
        slot = per_admin[i]
        by_iso.setdefault(a["iso3"], []).append(
            {
                "id": a["id"],
                "name": a["name"],
                "pixels": slot["pixels"] or 0,
                "low": bool((slot["pixels"] or 0) < 8),
                "land": slot["land"] or 0,
                "sum": slot["sum"],
                "lit": slot["lit"],
            }
        )
    for c in countries:
        payload = {"iso3": c["iso3"], "regions": by_iso.get(c["iso3"], [])}
        (reg_dir / f"{c['iso3']}.json").write_text(json.dumps(payload, separators=(",", ":")))
    log(f"region files {len(list(reg_dir.glob('*.json')))}")

    # Rankings sanity print.
    last = -1
    ranked = sorted(countries_out, key=lambda c: c["sum"][last], reverse=True)
    log("top 15 by light sum, latest year:")
    for c in ranked[:15]:
        log(f"  {c['iso3']:4} {c['name'][:28]:28} sum {c['sum'][last]:,}  lit {c['lit'][last]:,} km²  px {c['pixels']}")

    write_display_geoms(countries, admins)
    download_nasa()
    write_og(good_years[-1])
    log("data build done")


if __name__ == "__main__":
    main()
