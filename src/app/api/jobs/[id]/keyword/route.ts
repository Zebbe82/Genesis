import { getJobRow, toJobView } from "@/lib/db";
import { keywordKeptImages } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Lotto non trovato." }, { status: 404 });
  if (row.status === "running") {
    return Response.json(
      { error: "La cernita è ancora in corso." },
      { status: 409 },
    );
  }
  await keywordKeptImages(id);
  const fresh = getJobRow(id);
  if (!fresh) return Response.json({ error: "Lotto non trovato." }, { status: 404 });
  return Response.json(toJobView(fresh));
}
