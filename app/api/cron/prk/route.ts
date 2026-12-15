import { spawn } from "node:child_process";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false }, { status: 401 });
  if (!process.env.EARTHDATA_TOKEN) {
    return Response.json({
      ok: false,
      source: "GIBS",
      fetched: false,
      message: "EARTHDATA_TOKEN is not set. No new Black Marble night was fetched. The page keeps the committed series, or the GIBS annual index when that series is absent.",
    });
  }
  const output = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
    const child = spawn(process.execPath, ["scripts/cron-prk.mjs"], {
      cwd: process.cwd(),
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      stderr += err.message;
    });
    child.on("close", (code) => resolve({ stdout, stderr, code }));
  });
  const line = output.stdout
    .trim()
    .split("\n")
    .filter((row) => row.startsWith("{"))
    .at(-1);
  if (!line) {
    const detail = `${output.stderr}\n${output.stdout}`.replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]");
    return Response.json(
      { ok: false, source: "VNP46A2", fetched: false, exitCode: output.code, detail: detail.slice(-1200) },
      { status: 500 },
    );
  }
  return Response.json(JSON.parse(line));
}
