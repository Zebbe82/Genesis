import { ratioChoice } from "./ratios";
import type { Brief } from "./types";

export const SAFETY_MULTIPLIER = 3;
export const MAX_TARGET = 250;

/**
 * Chat model for brief parsing and prompt planning.
 * Culling prefers x-ai/grok-4-fast when that model is on the user's key.
 */
export const CHAT_MODEL = "google/gemini-2.5-flash";
export const CULL_MODEL_PREFERRED = "x-ai/grok-4-fast";
export const CULL_MODEL_FALLBACK = "google/gemini-2.5-flash";

export type StockModel = {
  id: string;
  name: string;
  role: "photo" | "illustration" | "layout";
  blurb: string;
  aspectRatios: readonly string[];
  resolution?: string;
  quality?: string;
  usdPerImage: number;
  priceNote: string;
};

/**
 * Locked 15 Oct 2026 from OpenRouter's image catalog
 * (`GET /api/v1/images/models`) and same-month comparisons.
 */
export const MODELS: readonly StockModel[] = [
  {
    id: "black-forest-labs/flux-3-image",
    name: "FLUX 3 Image",
    role: "photo",
    blurb:
      "Il più fotografico: pelle, luce e ambienti credibili per lo stock.",
    aspectRatios: [
      "21:9",
      "2:1",
      "16:9",
      "3:2",
      "7:5",
      "4:3",
      "5:4",
      "1:1",
      "4:5",
      "3:4",
      "5:7",
      "2:3",
      "9:16",
      "1:2",
      "9:21",
    ],
    resolution: "2K",
    usdPerImage: 0.1,
    priceNote: "Prezzo per immagine su OpenRouter (15 ott 2026).",
  },
  {
    id: "recraft/recraft-v4.1-pro",
    name: "Recraft V4.1 Pro",
    role: "illustration",
    blurb: "Il più adatto a illustrazioni e grafica, in raster pronto da ritagliare.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    usdPerImage: 0.21,
    priceNote: "Prezzo per immagine su OpenRouter (15 ott 2026).",
  },
  {
    id: "openai/gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst",
    role: "layout",
    blurb: "Il più preciso su cornici, bordi e copyspace centrale vuoto.",
    aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
    quality: "high",
    usdPerImage: 0.16,
    priceNote:
      "Prezzo a token: media di pianificazione a qualità alta, non un listino fisso.",
  },
] as const;

export function getModel(id: string): StockModel | undefined {
  return MODELS.find((model) => model.id === id);
}

/**
 * Tier sent to OpenRouter. A catalog value of 2K or 4K is lowered to 1.5K
 * so this control never asks the provider for 2K. Sharp then fits the long side.
 */
export function generationTier(model: { resolution?: string } | undefined): string | undefined {
  const value = model?.resolution?.trim();
  if (!value) return undefined;
  if (/^(2k|4k)$/i.test(value)) return "1.5K";
  return value;
}

export function suggestModelId(brief: Brief): string {
  if (brief.frames || brief.centralCopyspace) {
    return "openai/gpt-image-2.5-sunburst";
  }
  if (brief.illustrationCount > brief.photoCount) {
    return "recraft/recraft-v4.1-pro";
  }
  return "black-forest-labs/flux-3-image";
}

export function previewRatio(modelId: string, ratio: string) {
  const model = getModel(modelId);
  if (!model) {
    throw new Error("Modello sconosciuto");
  }
  return ratioChoice(ratio, model.aspectRatios);
}

export function estimateCost(modelId: string, targetCount: number) {
  const model = getModel(modelId);
  if (!model) {
    throw new Error("Modello sconosciuto");
  }
  const cap = targetCount * SAFETY_MULTIPLIER;
  return {
    cap,
    usd: cap * model.usdPerImage,
    note: model.priceNote,
    perImage: model.usdPerImage,
  };
}
