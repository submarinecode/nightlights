import fs from "node:fs";
import path from "node:path";
import type { RegionFile, WorldData } from "./types";

export function getWorld(): WorldData {
  const file = path.join(process.cwd(), "data", "world.json");
  return JSON.parse(fs.readFileSync(file, "utf8")) as WorldData;
}

export function getRegions(iso3: string): RegionFile {
  const file = path.join(process.cwd(), "data", "regions", `${iso3}.json`);
  if (!fs.existsSync(file)) return { iso3, regions: [] };
  return JSON.parse(fs.readFileSync(file, "utf8")) as RegionFile;
}
