import { getLabView, startLabRuns, refreshLabCosts, LabError } from "@/lib/culling-lab";
import { labEnabled } from "@/lib/lab-enabled";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{id: string}> };

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}
function failure(error: unknown) {
  return error instanceof LabError ? json({ error: error.message }, error.status)
    : json({ error: "Could not read the culling comparison." }, 500);
}
export async function GET(_request: Request, context: Context) {
  if (!labEnabled()) return json({ error: "Sample not found." }, 404);
  try { return json(getLabView((await context.params).id)); } catch (error) { return failure(error); }
}
export async function POST(request: Request, context: Context) {
  if (!labEnabled()) return json({ error: "Sample not found." }, 404);
  const origin = request.headers.get("origin");
  // Next's internal request URL can use a different host than the desktop renderer.
  const studioOrigin = process.env.GENESIS_STUDIO_ORIGIN;
  if (!studioOrigin || origin !== studioOrigin) return json({ error: "Open the comparison in Genesis." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid request." }, 400);
    const { id } = await context.params;
    if (body.refreshCosts === true) return json(await refreshLabCosts(id));
    return json(await startLabRuns(id, body.profileIds));
  } catch (error) { return failure(error); }
}
