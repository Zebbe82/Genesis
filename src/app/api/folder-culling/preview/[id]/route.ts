import fs from "node:fs/promises";
import { folderThumb } from "@/lib/folder-culling";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const bytes = await fs.readFile(folderThumb(id));
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" } });
  } catch { return new Response(null, { status: 404 }); }
}
