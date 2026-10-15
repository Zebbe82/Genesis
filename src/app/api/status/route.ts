import { getBalance } from "@/lib/credit";
import { MODELS } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    credit: getBalance(),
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
