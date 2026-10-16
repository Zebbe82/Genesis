import { knownPhotoKeyworderCredits } from "@/lib/photokeyworder";
import { imageProvider } from "@/lib/providers";
import { secretStatus } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const secrets = secretStatus();
  const provider = imageProvider();
  const photokeyworderCredits = secrets.photokeyworder ? knownPhotoKeyworderCredits() : null;
  const photokeyworderNote =
    secrets.photokeyworder && photokeyworderCredits == null
      ? "PhotoKeyworder non pubblica un saldo. credits_left arriva solo dopo ogni immagine elaborata. Il credito si controlla nel pannello dell'account."
      : null;
  return Response.json({
    openrouter: secrets.openrouter,
    photokeyworder: secrets.photokeyworder,
    photokeyworderCredits,
    photokeyworderNote,
    providerId: provider.id,
    providerLabel: provider.label,
  });
}
