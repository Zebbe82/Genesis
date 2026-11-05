import { readStudioMemory, saveStudioMemory } from "@/lib/studio-memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ memory: readStudioMemory() });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as unknown;
  if (!saveStudioMemory(body)) return Response.json({ error: "Could not save the studio choices." }, { status: 400 });
  return Response.json({ saved: true });
}
