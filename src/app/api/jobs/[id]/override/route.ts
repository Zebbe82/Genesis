import { CREDIT_REQUIRED, getBalance } from "@/lib/credit";
import { getJobRow, setImageVerdict, toJobView, updateJob } from "@/lib/db";
import { openRouterConfigured } from "@/lib/openrouter";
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
    if (getBalance() < 1) {
      updateJob(id, { error: CREDIT_REQUIRED });
    } else if (!openRouterConfigured()) {
      console.error("resume refused: image provider is not configured");
      updateJob(id, { error: "Generazione non disponibile sul server." });
    } else {
      updateJob(id, { status: "running", error: null });
      kickJob(id);
    }
  }

  const fresh = getJobRow(id);
  return Response.json(fresh ? toJobView(fresh) : view);
}
