import fs from "node:fs";
import { engineFileRel } from "@/lib/crop";
import { absoluteImagePath, getImageRow } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getImageRow(id);
  if (!row?.file_rel) {
    return Response.json({ error: "Immagine non trovata." }, { status: 404 });
  }
  const wantEngine = new URL(request.url).searchParams.get("source") === "engine";
  const engine = engineFileRel(row.file_rel);
  const relative =
    wantEngine && engine !== row.file_rel && fs.existsSync(absoluteImagePath(engine))
      ? engine
      : row.file_rel;
  const bytes = fs.readFileSync(absoluteImagePath(relative));
  return new Response(bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
    },
  });
}
