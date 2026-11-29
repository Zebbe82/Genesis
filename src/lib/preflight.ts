import { MJ_NOT_CONNECTED, MJ_VERIFICATION_PENDING, MJ_VERIFICATION_REQUIRED, isMidjourneyModel, refreshMidjourneyLink } from "./midjourney";
import { openRouterConfigured, openRouterKeyRejection } from "./openrouter";
import {
  photoKeyworderAccount,
  photoKeyworderKeyRejection,
} from "./photokeyworder";
import { providerForModel } from "./providers";

/** Generation uses the selected provider. Culling always uses the OpenRouter key. */
export function generationBlocker(modelId: string): string | null {
  const provider = providerForModel(modelId);
  if (!provider) return "This model has no provider.";
  if (!provider.configured()) {
    if (provider.id === "midjourney") return MJ_NOT_CONNECTED;
    return `The ${provider.label} API key is missing. It is required to generate images.`;
  }
  if (!openRouterConfigured()) {
    return "The OpenRouter API key is missing. It is required for culling.";
  }
  return null;
}

/** PhotoKeyworder is mandatory. `needed` is how many kept images still have to be keyworded. */
export async function keywordBlocker(needed: number): Promise<string | null> {
  const account = await photoKeyworderAccount("force");
  if (account.state === "revoked") return "Connect your PhotoKeyworder account again to start a batch.";
  if (account.state !== "connected") {
    return "The PhotoKeyworder API key is missing. A batch cannot start without keywording.";
  }
  const credits = account.credits;
  if (credits != null && credits < needed) {
    return `PhotoKeyworder has ${credits} credits. At least ${needed} are required.`;
  }
  return null;
}

/** Presence first, then a live rejection check. Neither call generates an image. */
export async function startBlocker(modelId: string, needed: number, sampleOnly = false): Promise<string | null> {
  if (isMidjourneyModel(modelId)) {
    const link = await refreshMidjourneyLink(0);
    if (link.verificationRequired) return MJ_VERIFICATION_REQUIRED;
    if (link.verificationPending) return MJ_VERIFICATION_PENDING;
  }
  return (
    generationBlocker(modelId) ??
    (sampleOnly ? null : await keywordBlocker(needed)) ??
    (await openRouterKeyRejection()) ??
    (sampleOnly ? null : await photoKeyworderKeyRejection())
  );
}
