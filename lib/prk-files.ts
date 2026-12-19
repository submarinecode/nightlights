import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PrkIndex, YearDoc } from "./prk";

export function prkSpansOnDisk(): string {
  const dir = path.join(process.cwd(), "public/prk/y");
  if (!existsSync(dir)) return "no nightly files";
  const parts: string[] = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    try {
      const doc = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as YearDoc;
      const days = doc.days.map((row) => String(row[0])).sort();
      if (!days.length) continue;
      parts.push(days[0] === days[days.length - 1] ? days[0] : `${days[0]} → ${days[days.length - 1]}`);
    } catch {
      // The backfill may be rewriting this file. Skip the torn read.
    }
  }
  return parts.join(" and ") || "no nightly files";
}

function disk(file: string): Buffer | null {
  const full = path.join(process.cwd(), file);
  if (!existsSync(full)) return null;
  return readFileSync(full);
}

async function blobBytes(pathname: string): Promise<Buffer | null> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  try {
    const { get } = await import("@vercel/blob");
    const result = await get(pathname, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  } catch {
    return null;
  }
}

function laterIndex(a: PrkIndex | null, b: PrkIndex | null): PrkIndex | null {
  if (!a) return b;
  if (!b) return a;
  const endA = a.coverage.end ?? "";
  const endB = b.coverage.end ?? "";
  return endB > endA ? b : a;
}

export async function readPrkIndex(): Promise<PrkIndex | null> {
  const file = disk("public/prk/index.json");
  const diskIndex = file ? (JSON.parse(file.toString()) as PrkIndex) : null;
  const remote = await blobBytes("prk/index.json");
  const blobIndex = remote ? (JSON.parse(remote.toString()) as PrkIndex) : null;
  return laterIndex(diskIndex, blobIndex);
}

export async function readPrkYear(year: string): Promise<YearDoc | null> {
  if (!/^\d{4}$/.test(year)) return null;
  const file = disk(`public/prk/y/${year}.json`);
  const diskDoc = file ? (JSON.parse(file.toString()) as YearDoc) : null;
  const remote = await blobBytes(`prk/y/${year}.json`);
  const blobDoc = remote ? (JSON.parse(remote.toString()) as YearDoc) : null;
  if (!diskDoc) return blobDoc;
  if (!blobDoc) return diskDoc;
  const byDate = new Map<string, unknown[]>();
  for (const row of diskDoc.days) byDate.set(String(row[0]), row);
  for (const row of blobDoc.days) byDate.set(String(row[0]), row);
  diskDoc.days = [...byDate.values()].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return diskDoc;
}

export async function readPrkNight(stamp: string): Promise<Buffer | null> {
  if (!/^\d{8}$/.test(stamp)) return null;
  const remote = await blobBytes(`prk/n/${stamp}.png`);
  if (remote) return remote;
  return disk(`public/prk/n/${stamp}.png`);
}
