#!/usr/bin/env python3
"""Nightly North Korea lights from Black Marble VNP46A2 Collection 002.

Reads EARTHDATA_TOKEN from the environment. The token is sent as a bearer
header and is never printed. Without a token the script exits and leaves the
committed series untouched. The site then shows that series, or the GIBS
annual index if no daily file has been built.

  python3 scripts/build_prk.py
  python3 scripts/build_prk.py --update
  python3 scripts/build_prk.py --dates 2016-01-21,2023-12-15
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from PIL import Image

RES = 15 / 3600  # native VNP46 grid
OUT_WEST, OUT_SOUTH, OUT_EAST, OUT_NORTH = 123.90, 37.40, 131.10, 43.20
# Clear nights: dark land p99 is ~0.2 nW. A hazy night can lift the p95 to ~1.
# 2 nW keeps city cores and drops that haze floor.
THRESHOLD = 2.0
EROSION_PX = 4  # ~1.5–1.9 km, national and province totals
CITY_EROSION_PX = 1  # ~0.4–0.5 km, so Sinuiju and Hyesan are not erased
PREVIEW = 8
START = dt.date(2012, 1, 19)
CMR = "https://cmr.earthdata.nasa.gov/search/granules.json"
NEEDED = ("h30v04", "h30v05", "h31v04", "h31v05")
TILES = {
    "h30v04": (120.0, 40.0, 130.0, 50.0),  # west, south, east, north
    "h30v05": (120.0, 30.0, 130.0, 40.0),
    "h31v04": (130.0, 40.0, 140.0, 50.0),
    "h31v05": (130.0, 30.0, 140.0, 40.0),
}
# id, name, lon, lat, radius km
CITIES = [
    ("pyongyang", "Pyongyang", 125.754, 39.039, 15),
    ("nampo", "Nampo", 125.440, 38.760, 10),
    ("sinuiju", "Sinuiju", 124.404, 40.091, 7),
    ("kaesong", "Kaesong", 126.564, 37.974, 8),
    ("wonsan", "Wonsan", 127.446, 39.156, 12),
    ("hamhung", "Hamhung", 127.536, 39.918, 10),
    ("chongjin", "Chongjin", 129.776, 41.796, 10),
    ("rason", "Rason", 130.297, 42.345, 12),
    ("hyesan", "Hyesan", 128.178, 41.396, 7),
]
WONSAN_KALMA = (127.478, 39.188, 8)
PROVINCE_EN = {
    "KP-01": "Pyongyang",
    "KP-02": "South Pyongan",
    "KP-03": "North Pyongan",
    "KP-04": "Chagang",
    "KP-05": "South Hwanghae",
    "KP-06": "North Hwanghae",
    "KP-07": "Kangwon",
    "KP-08": "South Hamgyong",
    "KP-09": "North Hamgyong",
    "KP-10": "Ryanggang",
    "KP-13": "Rason",
}
Q_GOOD, Q_POOR, Q_CLOUD, Q_SNOW, Q_MISSING = 0, 1, 2, 3, 4
ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get("NIGHTEYE_CACHE", "/tmp/nighteye-cache"))
H5_CACHE = Path("/tmp/prk-h5")
UA = "NightEye/1.0 (nighttime-lights research; https://nighteye.matthewlizak.pl)"


def log(msg: str) -> None:
    print(msg, flush=True)


def grid_shape():
    width = int(round((OUT_EAST - OUT_WEST) / RES))
    height = int(round((OUT_NORTH - OUT_SOUTH) / RES))
    lon = OUT_WEST + np.arange(width) * RES
    lat = OUT_NORTH - np.arange(height) * RES
    return height, width, lon, lat


def dilate(mask: np.ndarray, n: int) -> np.ndarray:
    m = mask.astype(bool)
    for _ in range(n):
        p = np.pad(m, 1, constant_values=False)
        m = p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return m


def load_json(url: str, dest: Path) -> dict:
    if dest.exists() and dest.stat().st_size > 1000:
        return json.loads(dest.read_text())
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=180) as resp:
        dest.write_bytes(resp.read())
    return json.loads(dest.read_text())


def geom_of(fc: dict, isos: set[str]):
    from shapely.geometry import shape
    from shapely.ops import unary_union

    buckets: dict[str, list] = {}
    for feat in fc["features"]:
        props = feat.get("properties") or {}
        iso = str(props.get("ADM0_A3") or props.get("adm0_a3") or props.get("ISO_A3") or "")
        if iso not in isos:
            continue
        try:
            geom = shape(feat["geometry"])
        except Exception:
            continue
        if geom.is_empty:
            continue
        buckets.setdefault(iso, []).append(geom)
    return {iso: unary_union(parts) for iso, parts in buckets.items()}


def build_masks():
    from rasterio.features import rasterize
    from rasterio.transform import from_bounds
    from shapely.geometry import Point
    from shapely.ops import unary_union

    height, width, lon, lat = grid_shape()
    admin0 = load_json(
        "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson",
        CACHE / "ne" / "admin0_10m.geojson",
    )
    admin1 = load_json(
        "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson",
        CACHE / "ne" / "admin1.geojson",
    )
    countries = geom_of(admin0, {"PRK", "CHN", "KOR", "RUS"})
    if "PRK" not in countries:
        raise SystemExit("Natural Earth has no PRK geometry")
    prk = countries["PRK"]
    foreign = unary_union([countries[k] for k in ("CHN", "KOR", "RUS") if k in countries])
    provinces = []
    for feat in admin1["features"]:
        props = feat.get("properties") or {}
        if str(props.get("adm0_a3") or "") != "PRK":
            continue
        code = str(props.get("iso_3166_2") or "").upper()
        name = PROVINCE_EN.get(code, str(props.get("name") or code))
        from shapely.geometry import shape

        provinces.append({"id": code, "name": name, "geom": shape(feat["geometry"])})
    provinces.sort(key=lambda p: p["id"])

    west_edge = float(lon[0] - RES / 2)
    east_edge = float(lon[-1] + RES / 2)
    north_edge = float(lat[0] + RES / 2)
    south_edge = float(lat[-1] - RES / 2)
    transform = from_bounds(west_edge, south_edge, east_edge, north_edge, width, height)
    prk_r = rasterize([(prk, 1)], out_shape=(height, width), transform=transform, dtype="uint8")
    foreign_r = rasterize([(foreign, 1)], out_shape=(height, width), transform=transform, dtype="uint8")
    prov_r = rasterize(
        [(p["geom"], i + 1) for i, p in enumerate(provinces)],
        out_shape=(height, width),
        transform=transform,
        dtype="uint8",
    )
    national = (prk_r == 1) & ~dilate(foreign_r == 1, EROSION_PX)
    prov_r = np.where(national, prov_r, 0).astype(np.uint8)
    city_ok = (prk_r == 1) & ~dilate(foreign_r == 1, CITY_EROSION_PX)
    lon2, lat2 = np.meshgrid(lon, lat)

    def circle(center_lon, center_lat, radius_km):
        dlat = (lat2 - center_lat) * 110.574
        dlon = (lon2 - center_lon) * (111.320 * np.cos(np.deg2rad(center_lat)))
        return (dlat * dlat + dlon * dlon) <= radius_km * radius_km

    cities = []
    city_masks = []
    for cid, name, clon, clat, radius in CITIES:
        pt = Point(clon, clat)
        if not prk.contains(pt):
            snapped = prk.boundary.interpolate(prk.boundary.project(pt))
            if pt.distance(snapped) < 0.04:
                # step a short way inside
                inward = Point(snapped.x + (prk.representative_point().x - snapped.x) * 0.02, snapped.y + (prk.representative_point().y - snapped.y) * 0.02)
                if prk.contains(inward):
                    clon, clat = float(inward.x), float(inward.y)
                elif prk.contains(prk.representative_point()):
                    nearest = prk.representative_point()
                    # keep the original if a  buffer still hits land; only snap when the point is offshore
                    if pt.distance(prk) < 0.03:
                        clon, clat = float(snapped.x), float(snapped.y)
                        _ = nearest
        mask = circle(clon, clat, radius) & city_ok
        if cid == "wonsan":
            mask = mask | (circle(*WONSAN_KALMA) & city_ok)
        city_masks.append(mask)
        cities.append({"id": cid, "name": name, "lon": round(clon, 3), "lat": round(clat, 3), "km": radius})
        log(f"  city {name}: {int(mask.sum())} px")
    dlat_km = 111.319490793 * RES
    dlon_km = 111.319490793 * RES * np.cos(np.deg2rad(lat))
    area = (dlat_km * dlon_km).astype(np.float32)[:, None]
    log(
        f"grid {width}x{height}  national {int(national.sum())} px  "
        f"prk {int((prk_r == 1).sum())}  border trimmed {int((prk_r == 1).sum() - national.sum())}"
    )
    return {
        "height": height,
        "width": width,
        "lon": lon,
        "lat": lat,
        "area": area,
        "national": national,
        "provinces": provinces,
        "province": prov_r,
        "cities": cities,
        "city_masks": city_masks,
        "prk": prk_r == 1,
    }


def yday(day: dt.date) -> str:
    return f"A{day.year}{day.timetuple().tm_yday:03d}"


def cmr_hrefs(start: dt.date, end: dt.date) -> dict[str, dict[str, str]]:
    """Map AYYYYDDD -> {tile: https url}, keeping the newest production time."""
    found: dict[str, dict[str, tuple[str, str]]] = {}
    page = 1
    while page < 20:
        params = {
            "short_name": "VNP46A2",
            "version": "2",
            "temporal": f"{start.isoformat()}T00:00:00Z,{end.isoformat()}T23:59:59Z",
            "bounding_box": f"{OUT_WEST},{OUT_SOUTH},{OUT_EAST},{OUT_NORTH}",
            "page_size": "2000",
            "page_num": str(page),
        }
        url = CMR + "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=90) as resp:
            entries = json.load(resp)["feed"].get("entry") or []
        for entry in entries:
            for link in entry.get("links") or []:
                href = link.get("href") or ""
                if not href.endswith(".h5") or href.startswith("s3:"):
                    continue
                name = href.rsplit("/", 1)[-1]
                parts = name.split(".")
                if len(parts) < 5 or parts[2] not in NEEDED:
                    continue
                code, tile, prod = parts[1], parts[2], parts[4]
                slot = found.setdefault(code, {})
                if tile not in slot or prod > slot[tile][0]:
                    slot[tile] = (prod, href)
        if len(entries) < 2000:
            break
        page += 1
    return {code: {tile: pair[1] for tile, pair in tiles.items()} for code, tiles in found.items()}


def download(url: str, dest: Path, token: str) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1_000_000:
        return dest
    tmp = dest.with_suffix(".part")
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "User-Agent": UA})
    last = "download failed"
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                tmp.write_bytes(resp.read())
            tmp.replace(dest)
            return dest
        except urllib.error.HTTPError as exc:
            last = f"HTTP {exc.code} for {dest.name}"
            if exc.code in (404, 401, 403):
                break
        except Exception as exc:
            last = f"{type(exc).__name__} for {dest.name}"
        log(f"retry {attempt + 1} {last}")
    raise RuntimeError(last)


def mosaic(paths: dict[str, Path], height: int, width: int):
    import h5py

    base = "/HDFEOS/GRIDS/VIIRS_Grid_DNB_2d/Data Fields"
    ntl = np.full((height, width), np.nan, np.float32)
    qf = np.full((height, width), 255, np.uint8)
    cloud = np.full((height, width), 65535, np.uint16)
    snow = np.full((height, width), 255, np.uint8)
    lat = OUT_NORTH - np.arange(height) * RES
    lon = OUT_WEST + np.arange(width) * RES
    for tile, path in paths.items():
        west, south, east, north = TILES[tile]
        rows = np.where((lat <= north + 1e-8) & (lat > south + 1e-8))[0]
        cols = np.where((lon >= west - 1e-8) & (lon < east - 1e-8))[0]
        if rows.size == 0 or cols.size == 0:
            continue
        tr0 = int(round((north - lat[rows[0]]) / RES))
        tc0 = int(round((lon[cols[0]] - west) / RES))
        tr1 = tr0 + len(rows)
        tc1 = tc0 + len(cols)
        with h5py.File(path, "r") as handle:
            ntl[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1] = handle[base + "/DNB_BRDF-Corrected_NTL"][tr0:tr1, tc0:tc1]
            qf[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1] = handle[base + "/Mandatory_Quality_Flag"][tr0:tr1, tc0:tc1]
            cloud[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1] = handle[base + "/QF_Cloud_Mask"][tr0:tr1, tc0:tc1]
            snow[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1] = handle[base + "/Snow_Flag"][tr0:tr1, tc0:tc1]
    return ntl, qf, cloud, snow


def classify(ntl, qf, cloud, snow, land: np.ndarray):
    known_cloud = (cloud != 65535) & ((((cloud >> 6) & 3) >= 2))
    valid = (ntl > -100) & (qf != 255)
    snowy = land & (snow == 1) & valid
    # Glowing snow contaminates the sum. Dark snow on mountains does not.
    bright_snow = snowy & (ntl >= 3.0)
    eligible = land & ~snowy
    observable = eligible & (qf == 0) & ~known_cloud & (ntl > -100)
    cloudy = land & (known_cloud | ((qf == 255) & ~snowy))
    poor = eligible & (qf >= 1) & (qf <= 5)
    land_n = int(land.sum()) or 1
    eligible_n = int(eligible.sum()) or 1
    clear_frac = float(observable.sum()) / eligible_n
    cloud_frac = float(cloudy.sum()) / land_n
    snow_frac = float(bright_snow.sum()) / land_n
    poor_frac = float(poor.sum()) / eligible_n
    if snow_frac >= 0.12:
        quality = Q_SNOW
    elif clear_frac < 0.50:
        quality = Q_MISSING if cloud_frac < 0.15 and poor_frac < 0.15 else Q_CLOUD
        if poor_frac >= 0.20 and cloud_frac < 0.20:
            quality = Q_POOR
    elif poor_frac > 0.35:
        quality = Q_POOR
    else:
        quality = Q_GOOD
    return observable, quality, clear_frac, cloud_frac, snow_frac


def zone_sum(ntl, observable, zone, area, threshold):
    use = observable & zone & (ntl >= threshold)
    if not np.any(use):
        return 0.0, 0.0
    weights = np.broadcast_to(area, ntl.shape)
    return float(np.sum(ntl[use] * weights[use])), float(np.sum(weights[use]))


def preview(ntl, observable, factor: int) -> np.ndarray:
    height, width = ntl.shape
    h2 = height // factor * factor
    w2 = width // factor * factor
    fh, fw = h2 // factor, w2 // factor
    rad = np.where(observable, ntl, np.nan)[:h2, :w2].reshape(fh, factor, fw, factor)
    seen = observable[:h2, :w2].reshape(fh, factor, fw, factor).any(axis=(1, 3))
    count = np.sum(np.isfinite(rad), axis=(1, 3))
    summed = np.nansum(rad, axis=(1, 3))
    mean = np.divide(summed, count, out=np.zeros(summed.shape, np.float32), where=count > 0)
    out = np.zeros((fh, fw), np.uint8)
    scaled = np.log1p(np.clip(mean, 0, None)) / np.log1p(120.0)
    out[seen] = np.clip(np.round(255 * np.clip(scaled[seen], 0, 1)), 1, 255).astype(np.uint8)
    return out


def score_paths(paths, masks, threshold: float, debug: bool):
    ntl, qf, cloud, snow = mosaic(paths, masks["height"], masks["width"])
    observable, quality, clear_frac, cloud_frac, snow_frac = classify(ntl, qf, cloud, snow, masks["national"])
    if debug:
        log(f"    clear {clear_frac:.2f} cloud {cloud_frac:.2f} snow {snow_frac:.2f} q {quality}")
        lat = masks["lat"]
        lon = masks["lon"]
        for name, clon, clat in (
            ("pyongyang", 125.754, 39.039),
            ("sinuiju", 124.404, 40.091),
            ("dandong", 124.383, 40.129),
            ("kaesong", 126.564, 37.974),
            ("paju", 126.78, 37.76),
        ):
            r = int(np.argmin(np.abs(lat - clat)))
            c = int(np.argmin(np.abs(lon - clon)))
            sl = ntl[max(0, r - 1) : r + 2, max(0, c - 1) : c + 2]
            finite = sl[sl > -100]
            med = float(np.median(finite)) if finite.size else None
            log(f"    {name:10} {med} national {bool(masks['national'][r, c])}")
        log("    sinuiju transect lon 124.40")
        col = int(np.argmin(np.abs(lon - 124.40)))
        for la in np.arange(40.18, 39.98, -0.01):
            r = int(np.argmin(np.abs(lat - la)))
            val = ntl[r, col]
            shown = None if val < -100 else round(float(val), 1)
            log(f"      {la:.2f} {shown} mask {int(masks['national'][r, col])}")
    if debug and quality == Q_GOOD:
        vals = ntl[observable]
        log(
            f"    observed med {np.median(vals):.2f} p95 {np.percentile(vals, 95):.2f} "
            f"p99 {np.percentile(vals, 99):.2f} max {vals.max():.1f}"
        )
    if quality != Q_GOOD:
        return [quality], preview(ntl, observable, PREVIEW)
    area = masks["area"]
    total, lit = zone_sum(ntl, observable, masks["national"], area, threshold)
    prov_sums, prov_lits = [], []
    for i in range(len(masks["provinces"])):
        zone = masks["province"] == (i + 1)
        # An unobserved province is not a blackout. Cities already use this rule.
        cover = float((observable & zone).sum()) / (float(zone.sum()) or 1.0)
        if cover < 0.50:
            prov_sums.append(None)
            prov_lits.append(None)
        else:
            s, a = zone_sum(ntl, observable, zone, area, threshold)
            prov_sums.append(round(s, 1))
            prov_lits.append(round(a, 1))
    city_sums, city_lits = [], []
    for mask in masks["city_masks"]:
        # A city is scored only when at least half of its pixels were observed.
        cover = float((observable & mask).sum()) / (float(mask.sum()) or 1.0)
        if cover < 0.50:
            city_sums.append(None)
            city_lits.append(None)
        else:
            s, a = zone_sum(ntl, observable, mask, area, threshold)
            city_sums.append(round(s, 1))
            city_lits.append(round(a, 1))
    row = [
        quality,
        round(total, 1),
        round(lit, 1),
        prov_sums,
        prov_lits,
        city_sums,
        city_lits,
    ]
    return row, preview(ntl, observable & (masks["prk"] | masks["national"]), PREVIEW)


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text)
    tmp.replace(path)


def read_json_stable(path: Path, tries: int = 8) -> dict | None:
    for _ in range(tries):
        try:
            first = path.read_bytes()
            second = path.read_bytes()
        except FileNotFoundError:
            return None
        if first != second:
            continue
        try:
            return json.loads(first)
        except json.JSONDecodeError:
            continue
    return None


def write_year(path: Path, year: int, threshold: float, provinces, cities, days: list, source: str) -> None:
    doc = {
        "source": source,
        "year": year,
        "threshold": threshold,
        "unit": "nW/cm²/sr" if source == "VNP46A2" else "DN",
        "provinces": [p["id"] for p in provinces],
        "cities": [c["id"] for c in cities],
        "days": days,
    }
    write_text_atomic(path, json.dumps(doc, separators=(",", ":")))


def _ranges(dates: list[str]) -> str:
    if not dates:
        return "no nights on file"
    parts = []
    start = prev = dates[0]
    for iso in dates[1:]:
        gap = (dt.date.fromisoformat(iso) - dt.date.fromisoformat(prev)).days
        if gap > 5:
            parts.append(start if start == prev else f"{start} → {prev}")
            start = iso
        prev = iso
    parts.append(start if start == prev else f"{start} → {prev}")
    return " and ".join(parts)


def rebuild_index(out: Path, masks, threshold: float, source: str) -> None:
    files = sorted(p for p in out.glob("y/*.json") if not p.name.endswith(".tmp"))
    all_days = []
    for path in files:
        doc = read_json_stable(path)
        if not doc:
            log(f"skip torn {path.name}")
            continue
        if doc.get("source") != source and source:
            source = doc.get("source", source)
        for row in doc["days"]:
            all_days.append(row)
    all_days.sort(key=lambda r: r[0])
    names = ["good", "poor", "cloud", "snow", "missing"]
    counts = {name: 0 for name in names}
    monthly: dict[str, list] = {}
    for row in all_days:
        counts[names[row[1]]] += 1
        if row[1] == Q_GOOD:
            monthly.setdefault(row[0][:7], []).append(row[2])
    months = [{"m": key, "sum": round(float(np.mean(vals)), 1), "nights": len(vals)} for key, vals in sorted(monthly.items())]
    anomalies = anomalies_from(all_days, masks["provinces"], masks["cities"])
    index = {
        "source": source,
        "product": "VNP46A2.002" if source == "VNP46A2" else "GIBS VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance",
        "variable": "DNB_BRDF-Corrected_NTL" if source == "VNP46A2" else "8-bit visualization DN",
        "unit": "nW·km²/cm²/sr" if source == "VNP46A2" else "DN·km²",
        "litUnit": "km²",
        "threshold": threshold,
        "preview": {"width": masks["width"] // PREVIEW, "height": masks["height"] // PREVIEW, "scale": PREVIEW, "cap": 120},
        "bbox": [OUT_WEST, OUT_SOUTH, OUT_EAST, OUT_NORTH],
        "coverage": {
            "start": all_days[0][0] if all_days else None,
            "end": all_days[-1][0] if all_days else None,
            "nights": len(all_days),
            "ranges": _ranges([row[0] for row in all_days]),
            **counts,
        },
        "provinces": [{"id": p["id"], "name": p["name"]} for p in masks["provinces"]],
        "cities": masks["cities"],
        "monthly": months,
        "anomalies": anomalies,
        "erosionKm": {"country": 1.7, "city": 0.45},
        "note": (
            "Country and province totals drop about 1.7 km inside the land border so Dandong and South Korea "
            "do not dominate the sum. Sinuiju and Hyesan sit closer to the river than that, so their city zones "
            "use a 0.5 km trim and can still contain some spill. A province or city with less than half its area "
            "observed is left blank, not scored as zero. Cloudy, snowy, and poor-quality nights are flagged "
            "and not scored. This is Black Marble radiance, not the GIBS 8-bit stretch."
            if source == "VNP46A2"
            else "EARTHDATA_TOKEN was unset. These numbers are the GIBS 8-bit visualization, not calibrated radiance."
        ),
    }
    write_text_atomic(out / "index.json", json.dumps(index, separators=(",", ":")))
    log(f"index {index['coverage']}")


def anomalies_from(days, provinces, cities):
    """Statistical spikes and drops. No causes are attached."""

    def series(pick):
        out = []
        for row in days:
            if row[1] != Q_GOOD:
                continue
            value = pick(row)
            if value is None:
                continue
            out.append((row[0], float(value)))
        return out

    zones = [("country", "North Korea", series(lambda row: row[2]))]
    for i, prov in enumerate(provinces):
        zones.append((prov["id"], prov["name"], series(lambda row, i=i: row[4][i])))
    for i, city in enumerate(cities):
        zones.append((city["id"], city["name"], series(lambda row, i=i: row[6][i] if row[6][i] is not None else None)))
    drops, spikes = [], []
    for zid, name, seq in zones:
        by_day = {d: v for d, v in seq}
        dates = [dt.date.fromisoformat(d) for d, _ in seq]
        residuals = []
        packed = []
        for day, value in seq:
            d = dt.date.fromisoformat(day)
            window = []
            for back in range(1, 31):
                prev = (d - dt.timedelta(days=back)).isoformat()
                if prev in by_day:
                    window.append(by_day[prev])
            if len(window) < 10:
                continue
            base = float(np.median(window))
            if base < 8:
                continue
            resid = value - base
            residuals.append(resid)
            packed.append((day, value, base, resid))
        if len(residuals) < 20:
            continue
        med = float(np.median(residuals))
        mad = float(np.median([abs(r - med) for r in residuals])) or 1.0
        scale = 1.4826 * mad
        for day, value, base, resid in packed:
            if abs(resid) < max(6 * scale, 0.40 * base):
                continue
            pct = (value - base) / base * 100
            item = {
                "d": day,
                "zone": name,
                "id": zid,
                "value": round(value, 1),
                "baseline": round(base, 1),
                "pct": round(pct, 1),
            }
            (spikes if resid > 0 else drops).append(item)
    drops.sort(key=lambda r: r["pct"])
    spikes.sort(key=lambda r: -r["pct"])
    return {"drops": drops[:12], "spikes": spikes[:12]}


def save_preview(out: Path, day: dt.date, frame: np.ndarray) -> None:
    dest = out / "n" / f"{day.strftime('%Y%m%d')}.png"
    dest.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(frame, mode="L").save(dest, optimize=True)


def save_mask(out: Path, masks) -> None:
    factor = PREVIEW
    land = masks["national"]
    h2 = land.shape[0] // factor * factor
    w2 = land.shape[1] // factor * factor
    fh, fw = h2 // factor, w2 // factor
    small = land[:h2, :w2].reshape(fh, factor, fw, factor).any(axis=(1, 3))
    dest = out / "mask.png"
    dest.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.where(small, 255, 0).astype(np.uint8), mode="L").save(dest)


def existing_days(out: Path) -> set[str]:
    found = set()
    for path in out.glob("y/*.json"):
        if path.name.endswith(".tmp"):
            continue
        doc = read_json_stable(path)
        if not doc:
            continue
        for row in doc.get("days") or []:
            found.add(row[0])
    return found


def latest_available() -> dt.date:
    hrefs = cmr_hrefs(dt.date.today() - dt.timedelta(days=150), dt.date.today())
    codes = sorted(hrefs)
    if not codes:
        return dt.date.today() - dt.timedelta(days=14)
    year = int(codes[-1][1:5])
    doy = int(codes[-1][5:8])
    return dt.date(year, 1, 1) + dt.timedelta(days=doy - 1)


def run_vnp(token: str, days: list[dt.date], out: Path, threshold: float, keep: bool, debug: bool) -> None:
    log("building masks")
    masks = build_masks()
    save_mask(out, masks)
    done = existing_days(out)
    by_year: dict[int, dict[str, dict[str, str]]] = {}
    for year in sorted({d.year for d in days}):
        lo = dt.date(year, 1, 1)
        hi = dt.date(year, 12, 31)
        log(f"CMR {year}")
        by_year[year] = cmr_hrefs(lo, hi)
    year_docs: dict[int, dict] = {}
    for day in days:
        iso = day.isoformat()
        if iso in done and not debug:
            continue
        code = yday(day)
        tiles = by_year.get(day.year, {}).get(code) or {}
        year_path = out / "y" / f"{day.year}.json"
        if day.year not in year_docs:
            if year_path.exists():
                year_docs[day.year] = json.loads(year_path.read_text())
            else:
                year_docs[day.year] = {
                    "source": "VNP46A2",
                    "year": day.year,
                    "threshold": threshold,
                    "unit": "nW/cm²/sr",
                    "provinces": [p["id"] for p in masks["provinces"]],
                    "cities": [c["id"] for c in masks["cities"]],
                    "days": [],
                }
        doc = year_docs[day.year]
        if not tiles:
            row = [iso, Q_MISSING]
            log(f"{iso} missing")
        else:
            paths = {}
            try:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    futs = {}
                    for tile, url in tiles.items():
                        dest = H5_CACHE / url.rsplit("/", 1)[-1]
                        futs[pool.submit(download, url, dest, token)] = tile
                    for fut in as_completed(futs):
                        path = fut.result()
                        name = path.name
                        tile = name.split(".")[2]
                        paths[tile] = path
                scored, frame = score_paths(paths, masks, threshold, debug)
                row = [iso, *scored]
                save_preview(out, day, frame)
                if scored[0] == Q_GOOD:
                    log(f"{iso} good sum {scored[1]} lit {scored[2]}")
                else:
                    log(f"{iso} flag {scored[0]}")
            except Exception as exc:
                log(f"{iso} failed {type(exc).__name__}: {exc}")
                row = None
            finally:
                if not keep:
                    for path in paths.values():
                        path.unlink(missing_ok=True)
        if row is None:
            continue
        doc["days"] = [r for r in doc["days"] if r[0] != iso]
        doc["days"].append(row)
        doc["days"].sort(key=lambda r: r[0])
        write_year(year_path, day.year, threshold, masks["provinces"], masks["cities"], doc["days"], "VNP46A2")
        if day.day in (1, 15) or day == days[-1]:
            rebuild_index(out, masks, threshold, "VNP46A2")
    rebuild_index(out, masks, threshold, "VNP46A2")


def parse_dates(args, done_hint: Path | None) -> list[dt.date]:
    if args.dates:
        return [dt.date.fromisoformat(s) for s in args.dates.split(",") if s]
    end = dt.date.fromisoformat(args.to) if args.to else latest_available()
    if args.update:
        have = existing_days(done_hint) if done_hint else set()
        start = dt.date.fromisoformat(max(have)) + dt.timedelta(days=1) if have else START
    else:
        start = dt.date.fromisoformat(args.start) if args.start else START
    if start > end:
        return []
    out = []
    day = start
    while day <= end:
        out.append(day)
        day += dt.timedelta(days=1)
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", default=None)
    parser.add_argument("--to", default=None)
    parser.add_argument("--dates", default=None)
    parser.add_argument("--update", action="store_true")
    parser.add_argument("--out", default=str(ROOT / "public" / "prk"))
    parser.add_argument("--threshold", type=float, default=THRESHOLD)
    parser.add_argument("--keep-h5", action="store_true")
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()
    out = Path(args.out)
    token = os.environ.get("EARTHDATA_TOKEN", "").strip()
    if not token:
        log("EARTHDATA_TOKEN is not set.")
        log("Create a free token at https://urs.earthdata.nasa.gov/profile (authorize LAADS DAAC).")
        log("NightEye will not invent VNP46A2 numbers. Re-run this script with the token, or use the GIBS annual index already on the site.")
        raise SystemExit(0)
    days = parse_dates(args, out)
    log(f"nights {len(days)} -> {out}")
    if not days:
        rebuild_index(out, build_masks(), args.threshold, "VNP46A2")
        return
    debug = args.debug or (args.dates is not None and len(days) <= 4)
    run_vnp(token, days, out, args.threshold, args.keep_h5, debug)


if __name__ == "__main__":
    main()
