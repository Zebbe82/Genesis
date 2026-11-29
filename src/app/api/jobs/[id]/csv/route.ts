import { getJobRow, listImages } from "@/lib/db";
import { DOWNLOAD_NEEDS_KEYWORDS, keptAreKeyworded } from "@/lib/delivery";
import { deliveryFilename, keywordCsv } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Batch not found." }, { status: 404 });
  const images = listImages(id);
  if (!keptAreKeyworded(images)) {
    return Response.json({ error: DOWNLOAD_NEEDS_KEYWORDS }, { status: 409 });
  }
  const kept = images.filter((image) => image.verdict === "keep");
  const csv = keywordCsv(kept.map((image, index) => ({
    filename: deliveryFilename(image, index), title: image.title ?? "",
    description: image.description ?? "", keywords: image.keywords ?? [],
  })));
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="lotto-${id.slice(0, 8)}.csv"`,
    },
  });
}
