import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import CountryApp from "@/components/CountryApp";
import PrkApp from "@/components/PrkApp";
import { getRegions, getWorld } from "@/lib/data";
import type { PrkIndex } from "@/lib/prk";
import prkIndexJson from "../../../public/prk/index.json";

const prkIndex = prkIndexJson as PrkIndex;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isoDate(value: string | undefined): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export function generateStaticParams() {
  return getWorld().countries.map((c) => ({ iso3: c.iso3 }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ iso3: string }>;
}): Promise<Metadata> {
  const { iso3 } = await params;
  const country = getWorld().countries.find((c) => c.iso3 === iso3.toUpperCase());
  if (!country) return { title: "Unknown country" };
  const daily = country.iso3 === "PRK" ? prkIndex : null;
  const description = daily
    ? `Night by night Black Marble radiance for North Korea, ${daily.coverage.start ?? "2012"} to ${daily.coverage.end ?? "the latest archive night"}.`
    : `Nighttime lights in ${country.name}: seasonal NASA VIIRS composites, state and province outlines, and the change since 2012.`;
  return {
    title: country.name,
    description,
    alternates: { canonical: `/country/${country.iso3}` },
    openGraph: {
      title: `${country.name} · NightEye`,
      description,
      url: `https://nighteye.matthewlizak.pl/country/${country.iso3}`,
    },
  };
}

export default async function CountryPage({
  params,
  searchParams,
}: {
  params: Promise<{ iso3: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { iso3 } = await params;
  const code = iso3.toUpperCase();
  if (iso3 !== code) redirect(`/country/${code}`);
  const world = getWorld();
  const country = world.countries.find((c) => c.iso3 === code);
  if (!country) notFound();
  const sp = await searchParams;
  if (code === "PRK") {
    const daily = prkIndex;
    if (daily) {
      return (
        <PrkApp
          index={daily}
          countries={world.countries}
          initialDate={isoDate(one(sp.d))}
          initialBaseline={isoDate(one(sp.b))}
        />
      );
    }
  }
  const latest = world.years[world.years.length - 1];
  const y = Number(one(sp.y));
  const b = Number(one(sp.b));
  const initialYear = world.years.includes(y) ? y : latest;
  const initialBaseline = world.years.includes(b) && b !== initialYear ? b : null;
  return (
    <CountryApp
      world={world}
      country={country}
      regions={getRegions(code).regions}
      initialYear={initialYear}
      initialBaseline={initialBaseline}
      initialPhoto={one(sp.photo) === "1"}
      initialRegion={one(sp.r) ?? null}
      dailyNote={
        code === "PRK"
          ? "This page is the GIBS 8-bit annual index. The daily Black Marble series is not in this build. It is produced by scripts/build_prk.py when EARTHDATA_TOKEN is set."
          : undefined
      }
    />
  );
}
