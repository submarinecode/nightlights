import { readPrkYear } from "@/lib/prk-files";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ year: string }> }) {
  const { year } = await params;
  const doc = await readPrkYear(year);
  if (!doc) return Response.json({ error: "missing" }, { status: 404 });
  return Response.json(doc);
}
