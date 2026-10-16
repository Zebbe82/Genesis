import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { absoluteImagePath, getImageRow, getJobRow, listImages } from "@/lib/db";
import { DOWNLOAD_NEEDS_KEYWORDS, keptAreKeyworded } from "@/lib/delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row) return Response.json({ error: "Lotto non trovato." }, { status: 404 });

  const images = listImages(id);
  if (!keptAreKeyworded(images)) {
    return Response.json({ error: DOWNLOAD_NEEDS_KEYWORDS }, { status: 409 });
  }
  const kept = images.filter((image) => image.verdict === "keep");
  const archive = new ZipArchive({ zlib: { level: 6 } });
  kept.forEach((image, index) => {
    const stored = getImageRow(image.id);
    if (!stored?.file_rel) return;
    const filename = `${String(index + 1).padStart(3, "0")}-${image.style}-${image.requestedRatio.replace(":", "x")}.jpg`;
    archive.file(absoluteImagePath(stored.file_rel), { name: filename });
  });
  void archive.finalize();

  const web = Readable.toWeb(archive) as ReadableStream;
  return new Response(web, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="lotto-${id.slice(0, 8)}.zip"`,
    },
  });
}
