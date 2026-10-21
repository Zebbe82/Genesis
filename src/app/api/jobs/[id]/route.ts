import { getJobRow, toJobView } from "@/lib/db";
import { kickJob } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (row.status === "running") kickJob(id);
  return Response.json(toJobView(row));
}
