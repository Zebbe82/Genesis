import { imageCatalog } from "./catalog";
import { midjourneyImageProvider } from "./midjourney";
import { openRouterImageProvider } from "./openrouter";
import type { ImageProvider } from "./types";

/**
 * Image generation registry. OpenRouter bills its own key.
 * Midjourney uses the desktop session on this computer and has no API key.
 * Prompts, aspect ratio, culling, and PhotoKeyworder stay put.
 * Culling keeps using the OpenRouter key.
 */
const registry: readonly ImageProvider[] = [openRouterImageProvider, midjourneyImageProvider];

for (const entry of imageCatalog) {
  if (!registry.some((item) => item.id === entry.id)) {
    throw new Error(`Provider ${entry.id} is not connected.`);
  }
}

export function imageProviders(): readonly ImageProvider[] {
  return registry;
}

export function imageProvider(id = "openrouter"): ImageProvider {
  const found = registry.find((item) => item.id === id);
  if (!found) throw new Error("Unknown image provider.");
  return found;
}

export function providerForModel(modelId: string): ImageProvider | null {
  return registry.find((item) => item.models.some((model) => model.id === modelId)) ?? null;
}

export type { GenerateImageRequest, ImageProvider } from "./types";
