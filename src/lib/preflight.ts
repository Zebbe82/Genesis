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
  if (!provider) return "Questo modello non ha un provider.";
  if (!provider.configured()) {
    return `Manca la chiave ${provider.label}. Serve per generare le immagini.`;
  }
  if (!openRouterConfigured()) {
    return "Manca la chiave OpenRouter. Serve per la cernita.";
  }
  return null;
}

/** PhotoKeyworder is mandatory. `needed` is how many kept images still have to be keyworded. */
export async function keywordBlocker(needed: number): Promise<string | null> {
  if (!photoKeyworderConfigured()) {
    return "Manca il token PhotoKeyworder. Senza keywording il lotto non parte.";
  }
  const credits = knownPhotoKeyworderCredits();
  if (credits != null && credits < needed) {
    return `PhotoKeyworder ha ${credits} crediti, dall'ultima immagine elaborata. Ne servono almeno ${needed}.`;
  }
  return null;
}

/** Presence first, then a live rejection check. Neither call generates an image. */
export async function startBlocker(modelId: string, needed: number): Promise<string | null> {
  return (
    generationBlocker(modelId) ??
    (await keywordBlocker(needed)) ??
    (await openRouterKeyRejection()) ??
    (await photoKeyworderKeyRejection())
  );
}
