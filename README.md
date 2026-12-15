# NightEye

Nighttime lights for every country, tracked from 2012 onward.

The world view is a three.js globe: a shaded sphere, a thin atmosphere, and a draped annual composite. Country pages use a canvas and a d3-geo projection instead. Admin-1 borders stay a crisp vector stroke, and a before/after swipe is an exact clip of two images. A tile pyramid (MapLibre or deck.gl) would be the better tool if each year were a zoomable tile set. Here each year is one equirectangular composite, so the canvas keeps the country view sharp without a second tiling pipeline.

Planned production URL: <https://nighteye.matthewlizak.pl>

## What you are looking at

The index is a seasonal mean of NASA GIBS `VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance` (21 March, 21 June, 21 September, 21 December, or the nearest available night). No account is required. The ocean background is the median DN of ocean pixels between 50°S and 50°N, subtracted per year. Lit pixels are those at least 30 DN above that floor.

- **Light sum** — Σ (DN − background) × pixel area in km².
- **Lit area** — ground area of those pixels.
- **Per million people** — light sum ÷ World Bank `SP.POP.TOTL`, × 1e6, only for years the Bank publishes.

The unit is **DN·km² on the GIBS 8-bit rendering**, not nW/cm²/sr. City cores clip at DN 255. High latitudes can include aurora or snow. The stretch is a visualization, not a calibrated radiance.

A separate control, “NASA 2012 · 2016”, shows the VIIRS Black Marble color photographs for 1 January 2012 and 1 January 2016. Those pictures are not the series behind the charts.

## Sources and licenses

| Source | Use | License |
| --- | --- | --- |
| NASA GIBS WMTS/WMS, VIIRS gap-filled DNB and Black Marble | Imagery and the quantitative index | US government work, public domain |
| Natural Earth 1:50m admin-0 and 1:10m admin-1 | Country and state/province outlines | Public domain |
| World Bank `SP.POP.TOTL` | Population, when a figure exists | CC BY 4.0 |

## Run

```bash
npm install
python3 -m pip install -r requirements.txt
python3 scripts/build_data.py
npm run topo
npm run dev
```

`npm run build` checks that `data/world.json` and the globe textures exist. The committed dataset is enough to build; regenerating it needs network access to GIBS, Natural Earth, and the World Bank API.

`scripts/to-topo.mjs` reads `/tmp/nighteye-geo` written by the Python script and writes `public/topo`.

## North Korea, daily

`/country/PRK` is a night-by-night series from Black Marble **VNP46A2 Collection 002**, field `DNB_BRDF-Corrected_NTL`, in nW/cm²/sr. Tiles h30v04, h30v05, h31v04, and h31v05 are mosaicked, clipped to the land border, and trimmed about 1.7 km along the Chinese and South Korean borders. A pixel counts at or above 2 nW/cm²/sr. Cloudy, poor-quality, and snow-bright nights are flagged and not scored. The page labels the source and the exact dates on file. This build is not a continuous record from 2012: it has early years plus 2022 onward, and the page says which ranges are present. If the daily files are absent, that route falls back to the GIBS annual index and says so.

```bash
export EARTHDATA_TOKEN=...   # Earthdata Login token, never commit it
python3 scripts/build_prk.py --start 2012-01-19
python3 scripts/build_prk.py --update
```

The token is read only from the environment. A daily Vercel cron (`/api/cron/prk`) and `.github/workflows/prk-daily.yml` call `--update` the same way. The cron needs `EARTHDATA_TOKEN`. The GitHub Action needs the same name as a repository secret. Neither writes the token into the client.

## A calibrated upgrade for the world index

The world and the other country pages still use the GIBS 8-bit index, not radiance.

1. **Earthdata Login** — free account at <https://urs.earthdata.nasa.gov/users/new>, token on the profile page, authorize LAADS DAAC, export `EARTHDATA_TOKEN`. That token is what the North Korea series uses. `python3 scripts/fetch_blackmarble.py` only lists yearly VNP46A4 granules; it does not recompute the world charts.
2. **EOG VIIRS Nighttime Lights** — a free registration at <https://eogdata.mines.edu/> is the practical way to download annual VNL `average_masked` GeoTIFFs in nW/cm²/sr for every country. Those files are behind login, so they are not fetched by the default build.

## Map and keyboard

- Click a country on the globe to open its dashboard.
- Shift-click a year to set or clear the baseline, then drag the divider.
- Arrow keys change year. Space plays the series. `/` focuses search.
- Shareable query: `?y=2020&b=2012`, `photo=1` for the NASA photographs, `r=` for a region.
