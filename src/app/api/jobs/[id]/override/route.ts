import { getJobRow, toJobView } from "@/lib/db";
import { applyImageOverride } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const body = (await request.json().catch(() => null)) as {
    imageId?: string;
    verdict?: "keep" | "reject";
  } | null;
  if (!body?.imageId || (body.verdict !== "keep" && body.verdict !== "reject")) {
    return Response.json({ error: "Invalid verdict." }, { status: 400 });
  }
  const existing = getJobRow(id);
  if (!existing) return Response.json({ error: "Batch not found." }, { status: 404 });

  const view = await applyImageOverride(id, body.imageId, body.verdict);
  if (!view || view.id !== id) {
    return Response.json({ error: "This image cannot be changed." }, { status: 400 });
  }
  const fresh = getJobRow(id);
  return Response.json(fresh ? toJobView(fresh) : view);
}
