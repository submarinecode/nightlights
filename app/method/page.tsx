import type { Metadata } from "next";
import Link from "next/link";
import { Mark } from "@/components/Shell";
import { getWorld } from "@/lib/data";
import type { PrkIndex } from "@/lib/prk";
import prkIndexJson from "../../public/prk/index.json";

const prkIndex = prkIndexJson as PrkIndex;

export const metadata: Metadata = {
  title: "Method",
  description: "How NightEye measures nighttime lights: NASA GIBS VIIRS, the ocean-floor threshold, and what the index is not.",
  alternates: { canonical: "/method" },
  openGraph: {
    title: "Method · NightEye",
    url: "https://nighteye.matthewlizak.pl/method",
  },
};

export default async function MethodPage() {
  const { years, method } = getWorld();
  const prk = prkIndex;
  const first = years[0];
  const last = years[years.length - 1];
  return (
    <article className="prose">
      <p className="kicker">
        <Link href="/">
          <Mark size={14} /> NightEye
        </Link>
      </p>
      <h1>Method</h1>
      <p>
        Every chart on NightEye is computed from public imagery. Nothing is interpolated to look smoother, and missing population is left blank.
      </p>
      <h2>Imagery</h2>
      <p>
        {method.service}. Layer <code>{method.layer}</code>. Each year from {first} to {last} is the mean of four dates —{" "}
        {method.seasons.join(", ")} — or the nearest night in that year when a date is missing. At least three of the four nights are required.
      </p>
      <p>
        The grid is {method.grid.width}×{method.grid.height}, about {method.grid.degrees.toFixed(3)}° per pixel. {method.background}{" "}
        A pixel counts as lit when it is at least {method.thresholdDn} DN above that floor.
      </p>
      <h2>What is counted</h2>
      <p>{method.lightSum}</p>
      <p>{method.litArea}</p>
      <p>{method.unit}</p>
      <p>{method.population}</p>
      <p>Per-person figures use only the countries that have a population number that year. They are not carried forward.</p>
      <h2>Borders</h2>
      <p>{method.borders}</p>
      <p>{method.moverRule}</p>
      <h2>Photographs</h2>
      <p>
        {method.nasaPhotographs} The NASA 2012 · 2016 control shows those pictures. It does not replace the index.
      </p>
      <h2>North Korea, night by night</h2>
      <p>
        <Link href="/country/PRK">The North Korea page</Link> uses NASA Black Marble VNP46A2 Collection 002, variable{" "}
        <code>DNB_BRDF-Corrected_NTL</code>, in nW/cm²/sr. Four tiles (h30v04, h30v05, h31v04, h31v05) are mosaicked and
        clipped to the Natural Earth land polygon. Country and province totals drop about 1.7 km inside the land border
        so Dandong and the South Korean side of the DMZ do not enter the sum. Sinuiju and Hyesan sit closer to the river
        than that, so their city zones use a 0.5 km trim and can still contain some spill. A pixel counts when radiance
        is at least 2 nW/cm²/sr. The sum is radiance times pixel area. Lit area is the ground area of those pixels.
      </p>
      <p>
        Nights are scored only when at least half the land mask is a high-quality, cloud-clear retrieval. A province or
        city is left blank when less than half of that zone was observed, so a cloud over Pyongyang is not stored as a
        radiance of zero. Cloudy, poor, snow-bright, and missing nights are stored as flags and left out of the 7-day
        and 30-day medians. The gap-filled
        sibling field is not used: on a cloudy night it invents a city. The world charts stay on the GIBS 8-bit index.
        If this build has no daily file, the North Korea page falls back to that annual index and says so.
      </p>
      <p>
        The committed night image is an 8× average, 216×174, used while the native mosaic loads. The map then requests
        the same four VNP46A2 tiles and draws the 15 arc-second grid, about 500 m, with no further downsample. A pixel
        readout shows the calibrated radiance and the quality flag: clear, cloud, snow, poor, or fill. Hotspots are
        connected groups of clear pixels at or above 2 nW/cm²/sr. The diff view subtracts two nights only where both
        pixels were clear and the change is at least 2 nW/cm²/sr. VNP46A2 has no stray-light flag, so a broad faint lift is reported and left in the score.
      </p>
      {prk && (
        <p>
          Coverage in this build: {prk.coverage.ranges ?? `${prk.coverage.start} to ${prk.coverage.end}`}.{" "}
          {prk.coverage.nights.toLocaleString()} nights in the index, {prk.coverage.good.toLocaleString()} scored. Nights
          outside those ranges are not in this build. Source {prk.product}. Unit {prk.unit}.
        </p>
      )}
      <h2>Limits</h2>
      <p>{method.caveat}</p>
      <p>
        The daily North Korea job reads <code>EARTHDATA_TOKEN</code> from the environment. It is already set on the Vercel
        project. It is not required to view the committed series. A free Earthdata Login is what produces that token.
        <code>scripts/fetch_blackmarble.py</code> can also list yearly VNP46A4 granules. A free account at eogdata.mines.edu
        is the practical route to calibrated annual VIIRS GeoTIFFs for the rest of the world. The world index does not use either.
      </p>
      <p>
        <Link href="/">Back to the globe</Link>
      </p>
    </article>
  );
}
