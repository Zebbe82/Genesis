import { readLocalSettings, updateLocalSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(readLocalSettings());
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    outputFolder?: unknown;
    compoundKeywords?: unknown;
    keywording?: unknown;
    upscaleEnabled?: unknown;
    cullingMode?: unknown;
  } | null;
  if (!body) return Response.json({ error: "Richiesta vuota." }, { status: 400 });
  try {
    return Response.json(updateLocalSettings(body));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save that choice.";
    return Response.json({ error: message }, { status: 400 });
  }
}
