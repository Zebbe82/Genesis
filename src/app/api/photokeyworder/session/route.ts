import { probePhotoKeyworderToken } from "@/lib/photokeyworder";
import { clearSecret, saveSecrets } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!token) {
    return Response.json(
      { error: "Inserisci la chiave API PhotoKeyworder." },
      { status: 400 },
    );
  }
  const rejection = await probePhotoKeyworderToken(token);
  if (rejection) {
    return Response.json({ error: rejection }, { status: 401 });
  }
  saveSecrets({ photokeyworder: token });
  return Response.json({ photokeyworder: true });
}

export function DELETE() {
  const status = clearSecret("photokeyworder");
  return Response.json({ photokeyworder: status.photokeyworder });
}
