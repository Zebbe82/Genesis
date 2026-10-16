import { openRouterConfigured } from "./openrouter";
import { photoKeyworderConfigured, photoKeyworderCredits } from "./photokeyworder";
import { providerForModel } from "./providers";
import { redactSecrets } from "./redact";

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
  try {
    const credits = await photoKeyworderCredits();
    if (credits < needed) {
      return `PhotoKeyworder ha ${credits} crediti. Ne servono almeno ${needed}, uno per ogni immagine tenuta.`;
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "PhotoKeyworder non risponde.";
    return redactSecrets(message);
  }
}
