import { photoKeyworderCredits } from "@/lib/photokeyworder";
import { imageProvider } from "@/lib/providers";
import { redactSecrets } from "@/lib/redact";
import { secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const secrets = secretStatus();
  const provider = imageProvider();
  let photokeyworderCredits: number | null = null;
  let photokeyworderNote: string | null = null;
  if (secrets.photokeyworder) {
    try {
      photokeyworderCredits = await photoKeyworderCredits();
    } catch (error) {
      const message = error instanceof Error ? error.message : "PhotoKeyworder non risponde.";
      photokeyworderNote = redactSecrets(message).slice(0, 180);
    }
  }
  return Response.json({
    openrouter: secrets.openrouter,
    photokeyworder: secrets.photokeyworder,
    photokeyworderCredits,
    photokeyworderNote,
    providerId: provider.id,
    providerLabel: provider.label,
  });
}
