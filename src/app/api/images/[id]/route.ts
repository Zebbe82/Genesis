import fs from "node:fs";
import { absoluteImagePath, getImageRow } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getImageRow(id);
  if (!row?.file_rel) {
    return Response.json({ error: "Immagine non trovata." }, { status: 404 });
  }
  const bytes = fs.readFileSync(absoluteImagePath(row.file_rel));
  return new Response(bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
    },
  });
}
