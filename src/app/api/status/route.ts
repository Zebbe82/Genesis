import { midjourneyGenerationActive } from "@/lib/db";
import { labEnabled } from "@/lib/lab-enabled";
import { refreshMidjourneyLink } from "@/lib/midjourney";
import { photoKeyworderAccount } from "@/lib/photokeyworder";
import { imageProvider } from "@/lib/providers";
import { secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secrets = secretStatus();
  const provider = imageProvider();
  const fresh = new URL(request.url).searchParams.get("fresh") === "1";
  const [midjourneyLink, account] = await Promise.all([
    refreshMidjourneyLink(fresh ? 0 : undefined),
    photoKeyworderAccount(),
  ]);
  if (account.state === "connected" || account.state === "revoked") void photoKeyworderAccount("refresh");
  return Response.json({
    developerLab: labEnabled(),
    openrouter: secrets.openrouter,
    photokeyworder: account.state === "connected",
    photokeyworderCredits: account.credits,
    providerId: provider.id,
    providerLabel: provider.label,
    midjourney: midjourneyLink.ready,
    midjourneyInUse: midjourneyGenerationActive(),
    midjourneyConnected: midjourneyLink.connected,
    midjourneyReady: midjourneyLink.ready,
    midjourneyVerification: midjourneyLink.verificationRequired === true,
    midjourneyVerificationPending: midjourneyLink.verificationPending === true,
    midjourneySigningIn: midjourneyLink.signingIn === true,
    midjourneyNeedsSignIn: midjourneyLink.needsSignIn === true,
  });
}
