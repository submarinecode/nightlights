import WorldApp from "@/components/WorldApp";
import { getWorld } from "@/lib/data";

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function yearOf(value: string | undefined, years: number[], fallback: number): number {
  const n = Number(value);
  return years.includes(n) ? n : fallback;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const world = getWorld();
  const sp = await searchParams;
  const latest = world.years[world.years.length - 1];
  const initialYear = yearOf(one(sp.y), world.years, latest);
  const baselineRaw = yearOf(one(sp.b), world.years, -1);
  const initialBaseline = baselineRaw === initialYear ? null : baselineRaw > 0 ? baselineRaw : null;
  const initialPhoto = one(sp.photo) === "1";
  return (
    <WorldApp
      world={world}
      initialYear={initialYear}
      initialBaseline={initialBaseline}
      initialPhoto={initialPhoto}
    />
  );
}
