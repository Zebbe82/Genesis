import { MJ_NOT_CONNECTED, isMidjourneyModel, refreshMidjourneyConnection } from "./midjourney";
import { openRouterConfigured, openRouterKeyRejection } from "./openrouter";
import {
  knownPhotoKeyworderCredits,
  photoKeyworderConfigured,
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
  if (!photoKeyworderConfigured()) {
    return "The PhotoKeyworder API key is missing. A batch cannot start without keywording.";
  }
  const credits = knownPhotoKeyworderCredits();
  if (credits != null && credits < needed) {
    return `PhotoKeyworder has ${credits} credits from the last processed image. At least ${needed} are required.`;
  }
  return null;
}

/** Presence first, then a live rejection check. Neither call generates an image. */
export async function startBlocker(modelId: string, needed: number): Promise<string | null> {
  if (isMidjourneyModel(modelId)) await refreshMidjourneyConnection(0);
  return (
    generationBlocker(modelId) ??
    (await keywordBlocker(needed)) ??
    (await openRouterKeyRejection()) ??
    (await photoKeyworderKeyRejection())
  );
}
