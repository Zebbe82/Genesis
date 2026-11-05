import { refreshMidjourneyLink } from "@/lib/midjourney";
import { knownPhotoKeyworderCredits } from "@/lib/photokeyworder";
import { imageProvider } from "@/lib/providers";
import { secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const secrets = secretStatus();
  const provider = imageProvider();
  const midjourneyLink = await refreshMidjourneyLink().catch(() => ({ connected: false, ready: false }));
  const photokeyworderCredits = secrets.photokeyworder ? knownPhotoKeyworderCredits() : null;
  const photokeyworderNote =
    secrets.photokeyworder && photokeyworderCredits == null
      ? "PhotoKeyworder does not publish a balance. credits_left arrives only after each processed image. Check credit in the account dashboard."
      : null;
  return Response.json({
    openrouter: secrets.openrouter,
    photokeyworder: secrets.photokeyworder,
    photokeyworderCredits,
    photokeyworderNote,
    providerId: provider.id,
    providerLabel: provider.label,
    midjourney: midjourneyLink.ready,
    midjourneyConnected: midjourneyLink.connected,
    midjourneyReady: midjourneyLink.ready,
  });
}
