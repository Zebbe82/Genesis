import { controlFolder, decideFolderItem, folderHistory, folderView, scanFolder } from "@/lib/folder-culling";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export async function POST(request: Request) {
  const secret = Buffer.from(process.env.GENESIS_FOLDER_TOKEN || "");
  const supplied = Buffer.from(request.headers.get("x-genesis-folder") || "");
  if (process.platform !== "win32" || !secret.length || secret.length !== supplied.length || !timingSafeEqual(secret, supplied)) {
    return new Response(null, { status: 403 });
  }
  try {
    const { action, root, id, mode, page, itemId } = await request.json();
    if (action === "list") return Response.json(folderHistory());
    if (action === "scan" && typeof root === "string") return Response.json(await scanFolder(root));
    if (typeof id !== "string") throw new Error("Select a folder batch.");
    if (action === "view") return Response.json(folderView(id, Number.isSafeInteger(page) && page >= 0 ? page : 0));
    if (mode && !["folder","recycle"].includes(mode)) throw new Error("Unknown destination.");
    if ((action === "keep" || action === "reject") && typeof itemId === "string") return Response.json(await decideFolderItem(id, itemId, action, mode));
    if (!["start","retry","pause","resume"].includes(action)) throw new Error("Unknown folder action.");
    return Response.json(controlFolder(id, action, mode));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const technical = /SQLITE|constraint|ENOENT|EPERM|EACCES|scandir|lstat|realpath/i.test(message);
    return Response.json({ error: technical ? "The folder is unavailable or already has an active check." : message || "Could not open the folder batch." }, { status: 400 });
  }
}
