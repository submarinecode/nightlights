#!/usr/bin/env python3
"""Optional NASA Black Marble (VNP46A4) access check.

The live NightEye site does not need this. It is the upgrade path to calibrated
radiance (nW/cm²/sr) at 15 arc-seconds.

  1. Create a free Earthdata Login: https://urs.earthdata.nasa.gov/users/new
  2. Open your profile and generate a token (Earthdata Login → Profile → Generate Token).
  3. Authorize the "LAADS DAAC Data Pool" application if Earthdata asks.
  4. export EARTHDATA_TOKEN=...
  5. python3 scripts/fetch_blackmarble.py --year 2023

The script lists VNP46A4 granules (public CMR) and, when a token is set, requests
one granule from LAADS. It does not zonal-stat the archive: a global year is
hundreds of HDF5 tiles. For a practical calibrated rebuild, a free EOG account
(https://eogdata.mines.edu/) and the annual VNL average_masked GeoTIFFs are the
smaller download. Point that at a future ingest; do not commit the rasters.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request


def get(url: str, token: str | None = None, timeout: int = 60) -> bytes:
    headers = {"User-Agent": "NightEye/1.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--year", type=int, default=2023)
    args = parser.parse_args()
    token = os.environ.get("EARTHDATA_TOKEN", "").strip()
    cmr = (
        "https://cmr.earthdata.nasa.gov/search/granules.json?"
        f"short_name=VNP46A4&temporal={args.year}-01-01,{args.year}-12-31&page_size=5"
    )
    try:
        payload = json.loads(get(cmr))
    except Exception as exc:  # noqa: BLE001
        print(f"CMR query failed: {exc}", file=sys.stderr)
        return 1
    entries = payload.get("feed", {}).get("entry", [])
    print(f"VNP46A4 granules visible in CMR for {args.year}: {payload.get('feed', {}).get('opensearch:totalResults', len(entries))}")
    for entry in entries[:5]:
        links = [l.get("href") for l in entry.get("links", []) if "hdf" in (l.get("href") or "")]
        print(" ", entry.get("title", "")[:90])
        if links:
            print("   ", links[0][:140])
    if not token:
        print()
        print("EARTHDATA_TOKEN is not set. The site already runs on NASA GIBS without it.")
        print("Create a free token at https://urs.earthdata.nasa.gov/profile to download LAADS VNP46A4.")
        print("For annual GeoTIFFs in nW/cm²/sr, register at https://eogdata.mines.edu/ (EOG VIIRS VNL).")
        return 0
    href = None
    for entry in entries:
        for link in entry.get("links", []):
            href = link.get("href") or ""
            if href.endswith(".h5") or ".h5" in href:
                break
        else:
            continue
        break
    if not href:
        print("No HDF5 link in the first CMR page.")
        return 1
    try:
        # A ranged GET proves the token can read LAADS without pulling the whole tile.
        req = urllib.request.Request(href, headers={"User-Agent": "NightEye/1.0", "Authorization": f"Bearer {token}", "Range": "bytes=0-64"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            print(f"LAADS read ok: HTTP {resp.status} {href.split('/')[-1]}")
    except Exception as exc:  # noqa: BLE001
        print(f"Token was set but LAADS refused the granule: {exc}", file=sys.stderr)
        print("Confirm the token is current and that LAADS DAAC is authorized on the Earthdata profile.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
