import { getJobRow, listImages } from "@/lib/db";
import { DOWNLOAD_NEEDS_KEYWORDS, keptAreKeyworded } from "@/lib/delivery";
import { agencyExportName } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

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
  const lines = ["Filename,Title,Description,Keywords"];
  kept.forEach((image, index) => {
    const filename = agencyExportName({ index, title: image.title || "image" });
    lines.push(
      [
        cell(filename),
        cell(image.title ?? ""),
        cell(image.description ?? ""),
        cell((image.keywords ?? []).join(", ")),
      ].join(","),
    );
  });
  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="lotto-${id.slice(0, 8)}.csv"`,
    },
  });
}
