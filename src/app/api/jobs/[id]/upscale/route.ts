import { getJobRow, setJobUpscaleEnabled, toJobView } from "@/lib/db";
import { upscaleKeptNow } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (row.lab_sample) return Response.json({ error: "Sample images are kept at their generated resolution." }, { status: 409 });
  const body = (await request.json().catch(() => null)) as { enabled?: boolean; run?: boolean } | null;
  if (body?.enabled === false && !body.run) {
    setJobUpscaleEnabled(id, false);
    const fresh = getJobRow(id);
    return Response.json(fresh ? toJobView(fresh) : { error: "Batch not found." });
  }
  setJobUpscaleEnabled(id, true);
  const runningEarly = row.status === "running" && (row.pipeline_stage === "generate" || row.pipeline_stage === "keyword");
  if (!runningEarly) void upscaleKeptNow(id);
  const fresh = getJobRow(id);
  return Response.json(fresh ? toJobView(fresh) : { error: "Batch not found." });
}
