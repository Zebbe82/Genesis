import { getJobRow, toJobView } from "@/lib/db";
import { batchWorkInProgress, requestStop } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (row.status === "running") await requestStop(id);
  const fresh = getJobRow(id);
  if (!fresh) return Response.json({ error: "Batch not found." }, { status: 404 });
  return Response.json({ ...toJobView(fresh), finishingStop: fresh.status === "stopped" && batchWorkInProgress(id) });
}
