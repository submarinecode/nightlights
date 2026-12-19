import { buildRaster } from "@/lib/prk-raster-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isoFromStamp(stamp: string): string | null {
  if (!/^\d{8}$/.test(stamp)) return null;
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

export async function GET(_req: Request, { params }: { params: Promise<{ stamp: string }> }) {
  const { stamp } = await params;
  const iso = isoFromStamp(stamp);
  if (!iso) return Response.json({ error: "bad date" }, { status: 400 });
  const token = process.env.EARTHDATA_TOKEN?.trim();
  if (!token) {
    return Response.json(
      { error: "EARTHDATA_TOKEN is not set. The native raster was not fetched." },
      { status: 503 },
    );
  }
  try {
    const packed = await buildRaster(iso, token);
    return new Response(new Uint8Array(packed), {
      headers: {
        "content-type": "application/gzip",
        "cache-control": "public, max-age=86400",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "raster failed";
    const safe = message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 180);
    return Response.json({ error: safe }, { status: 502 });
  }
}
