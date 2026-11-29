import { getJobRow, isCreditPaused, toJobView } from "@/lib/db";
import { keywordKeptImages } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (isCreditPaused(row)) {
    return Response.json({ error: "Resume the batch before keywording kept images." }, { status: 409 });
  }
  if (row.status === "running") {
    return Response.json({ error: "Culling is still running." }, { status: 409 });
  }
  await keywordKeptImages(id);
  const fresh = getJobRow(id);
  if (!fresh) return Response.json({ error: "Batch not found." }, { status: 404 });
  return Response.json(toJobView(fresh));
}
