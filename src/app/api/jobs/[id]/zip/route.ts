import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { absoluteImagePath, getImageRow, getJobRow, listImages } from "@/lib/db";
import {
  DOWNLOAD_NEEDS_KEYWORDS,
  DOWNLOAD_NEEDS_UPSCALE,
  agencyZipPath,
  keptAreKeyworded,
  keptAreUpscaled,
} from "@/lib/delivery";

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
  if (!keptAreUpscaled(images)) {
    return Response.json({ error: DOWNLOAD_NEEDS_UPSCALE }, { status: 409 });
  }
  const kept = images.filter((image) => image.verdict === "keep");
  const archive = new ZipArchive({ zlib: { level: 6 } });
  for (const [index, image] of kept.entries()) {
    const stored = getImageRow(image.id);
    let rel: string;
    try {
      rel = agencyZipPath(stored?.agency_rel);
    } catch {
      return Response.json({ error: DOWNLOAD_NEEDS_UPSCALE }, { status: 409 });
    }
    const filename = `${String(index + 1).padStart(3, "0")}-${image.style}-${image.requestedRatio.replace(":", "x")}.jpg`;
    archive.file(absoluteImagePath(rel), { name: filename });
  }
  void archive.finalize();

  const web = Readable.toWeb(archive) as ReadableStream;
  return new Response(web, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="lotto-${id.slice(0, 8)}.zip"`,
    },
  });
}
