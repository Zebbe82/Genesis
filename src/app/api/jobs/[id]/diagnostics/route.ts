import { getJobRow } from "@/lib/db";
import { batchLogName, downloadableLog } from "@/lib/batch-log";
import { batchDiagnostics } from "@/lib/diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (new URL(_request.url).searchParams.get("format") === "log") {
    const log = downloadableLog(row);
    return new Response(log ?? "Log unavailable.", { status: log === null ? 404 : 200, headers: {
      "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="${batchLogName(row)}"`
    } });
  }
  return new Response(JSON.stringify(batchDiagnostics(row), null, 2), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="genesis-diagnostics-${row.id.replace(/[^a-z0-9-]/gi, "")}.json"` },
  });
}
