import { getJobRow, setImageVerdict, toJobView, updateJob } from "@/lib/db";
import { generationBlocker, keywordBlocker } from "@/lib/preflight";
import { kickJob } from "@/lib/runner";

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
    return Response.json({ error: "Verdetto non valido." }, { status: 400 });
  }
  const existing = getJobRow(id);
  if (!existing) return Response.json({ error: "Lotto non trovato." }, { status: 404 });

  const view = setImageVerdict(body.imageId, body.verdict);
  if (!view || view.id !== id) {
    return Response.json({ error: "Immagine non modificabile." }, { status: 400 });
  }

  const row = getJobRow(id);
  if (
    row &&
    row.status === "done" &&
    row.kept_count < row.target_count &&
    row.attempt_count < row.safety_cap
  ) {
    const need = Math.max(1, row.target_count - row.kept_count);
    const blocked = generationBlocker(row.model_id) ?? (await keywordBlocker(need));
    if (blocked) {
      updateJob(id, { error: blocked });
    } else {
      updateJob(id, { status: "running", error: null });
      kickJob(id);
    }
  }

  const fresh = getJobRow(id);
  return Response.json(fresh ? toJobView(fresh) : view);
}
