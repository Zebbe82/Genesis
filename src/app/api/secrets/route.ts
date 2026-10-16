import { SECRET_FIELDS, type SecretFieldId } from "@/lib/secret-fields";
import { saveSecrets, secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(secretStatus());
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Partial<
    Record<SecretFieldId, unknown>
  > | null;
  if (!body) return Response.json({ error: "Chiavi mancanti." }, { status: 400 });
  const input: Partial<Record<SecretFieldId, unknown>> = {};
  for (const field of SECRET_FIELDS) input[field.id] = body[field.id];
  return Response.json(saveSecrets(input));
}
