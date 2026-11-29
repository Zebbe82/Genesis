import { generateImage, openRouterConfigured } from "../openrouter";
import { explicitAspectRatio } from "../ratios";
import { imageCatalog } from "./catalog";
import type { ImageProvider } from "./types";

const entry = imageCatalog.find((item) => item.id === "openrouter");
if (!entry) throw new Error("OpenRouter manca dal catalogo immagini.");

/** The only image provider shipped in this version. */
export const openRouterImageProvider: ImageProvider = {
  id: entry.id,
  label: entry.label,
  secretField: entry.secretField,
  models: entry.models,
  configured: openRouterConfigured,
  async generate(request) {
    const aspectRatio = explicitAspectRatio(request.aspectRatio);
    return generateImage({
      modelId: request.modelId,
      prompt: request.prompt,
      aspectRatio,
      quality: request.quality,
      signal: request.signal,
      onDiagnostic: request.onDiagnostic,
    });
  },
};
