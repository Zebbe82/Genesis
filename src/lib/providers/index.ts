import { imageCatalog } from "./catalog";
import { openRouterImageProvider } from "./openrouter";
import type { ImageProvider } from "./types";

/**
 * Image generation registry. OpenRouter is the only provider.
 * Adding another one later is a new module in this folder, one entry in
 * catalog.ts, and one field in secret-fields.ts. Prompts, aspect ratio,
 * culling, and PhotoKeyworder stay put. Culling keeps using the OpenRouter key.
 */
const registry: readonly ImageProvider[] = [openRouterImageProvider];

for (const entry of imageCatalog) {
  if (!registry.some((item) => item.id === entry.id)) {
    throw new Error(`Provider ${entry.id} non è collegato.`);
  }
}

export function imageProviders(): readonly ImageProvider[] {
  return registry;
}

export function imageProvider(id = "openrouter"): ImageProvider {
  const found = registry.find((item) => item.id === id);
  if (!found) throw new Error("Provider immagini sconosciuto.");
  return found;
}

export function providerForModel(modelId: string): ImageProvider | null {
  return registry.find((item) => item.models.some((model) => model.id === modelId)) ?? null;
}

export type { GenerateImageRequest, ImageProvider } from "./types";
