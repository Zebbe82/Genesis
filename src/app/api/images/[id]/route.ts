import fs from "node:fs";
import { engineFileRel } from "@/lib/crop";
import { absoluteImagePath, getImageRow, getJobRow } from "@/lib/db";
import { appendBatchLog } from "@/lib/batch-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getImageRow(id);
  if (!row?.file_rel) {
    return Response.json({ error: "Image not found." }, { status: 404 });
  }
  const wantEngine = new URL(request.url).searchParams.get("source") === "engine";
  const engine = engineFileRel(row.file_rel);
  const relative =
    wantEngine && engine !== row.file_rel && fs.existsSync(absoluteImagePath(engine))
      ? engine
      : row.file_rel;
  try {
    const bytes = fs.readFileSync(absoluteImagePath(relative));
    return new Response(bytes, {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" },
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code || "read_failed";
    const job = getJobRow(row.job_id);
    if (job) appendBatchLog(job, "WARN", `Image ${id} cannot be displayed: ${code}; ${relative}`);
    return Response.json({ error: "The local image file is missing or cannot be read. See the batch log.", code },
      { status: code === "ENOENT" ? 404 : 503, headers: { "Cache-Control": "no-store" } });
  }
}
