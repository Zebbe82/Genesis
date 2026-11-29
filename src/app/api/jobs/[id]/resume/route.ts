import { resumeBatch } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const result = await resumeBatch(id);
  return Response.json(result.error ? { error: result.error } : { status: "running" }, { status: result.status });
}
