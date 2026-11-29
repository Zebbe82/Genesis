import { labEnabled } from "@/lib/lab-enabled";
import { photoKeyworderConfigured, probePhotoKeyworderToken } from "@/lib/photokeyworder";
import { desktopPhotoKeyworder } from "@/lib/photokeyworder-credentials";
import { resumeReconnectedKeywording } from "@/lib/runner";
import { SECRET_FIELDS, type SecretFieldId } from "@/lib/secret-fields";
import { saveSecrets, secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({
    ...secretStatus(), photokeyworder: await photoKeyworderConfigured(), developerEdition: labEnabled(),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Partial<
    Record<SecretFieldId, unknown>
  > | null;
  if (!body) return Response.json({ error: "Chiavi mancanti." }, { status: 400 });
  const input: Partial<Record<SecretFieldId, unknown>> = {};
  for (const field of SECRET_FIELDS) {
    if (field.id === "photokeyworder" && desktopPhotoKeyworder()) continue;
    input[field.id] = body[field.id];
  }
  const token = typeof input.photokeyworder === "string" ? input.photokeyworder.trim() : "";
  if (token) {
    if (token.length > 500 || /[\r\n]/.test(token)) return Response.json({ error: "Invalid API key." }, { status: 400 });
    const rejection = await probePhotoKeyworderToken(token);
    if (rejection) return Response.json({ error: rejection }, { status: 401 });
  }
  const saved = saveSecrets(input);
  if (token) await resumeReconnectedKeywording(true);
  return Response.json({ ...saved, photokeyworder: await photoKeyworderConfigured() });
}
