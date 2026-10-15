import { openRouterConfigured } from "@/lib/openrouter";
import { photoKeyworderConfigured } from "@/lib/photokeyworder";
import { MODELS } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    openrouter: openRouterConfigured(),
    photokeyworder: photoKeyworderConfigured(),
    models: MODELS.map((model) => ({
      id: model.id,
      name: model.name,
      role: model.role,
      blurb: model.blurb,
      usdPerImage: model.usdPerImage,
      priceNote: model.priceNote,
    })),
  });
}
