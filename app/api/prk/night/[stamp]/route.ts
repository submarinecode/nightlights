import { readPrkNight } from "@/lib/prk-files";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ stamp: string }> }) {
  const { stamp } = await params;
  const png = await readPrkNight(stamp);
  if (!png) return new Response("missing", { status: 404 });
  return new Response(new Uint8Array(png), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" },
  });
}
