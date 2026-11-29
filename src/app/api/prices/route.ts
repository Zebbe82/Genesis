import { openRouterPrices } from "@/lib/openrouter-prices";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return Response.json(await openRouterPrices(new URL(request.url).searchParams.get("refresh") === "1"), { headers: { "Cache-Control": "no-store" } });
}
