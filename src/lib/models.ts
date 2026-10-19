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
  /** True when OpenRouter has no flat per-image price and usdPerImage is a published estimate. */
  priceIsEstimate?: boolean;
  priceNote: string;
};

export function formatUsd(value: number): string {
  const text = new Intl.NumberFormat("it-IT", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(value);
  return `${text} $`;
}

export function modelMenuLabel(model: StockModel): string {
  const price = formatUsd(model.usdPerImage);
  return model.priceIsEstimate ? `${model.name} · circa ${price}` : `${model.name} · ${price}`;
}

/**
 * Locked 15 Oct 2026 from OpenRouter's image catalog
 * (`GET /api/v1/images/models`) and same-month comparisons.
 */
export const MODELS: readonly StockModel[] = [
  {
    id: "black-forest-labs/flux-3-image",
    name: "FLUX 3",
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
    usdPerImage: 0.07,
    priceNote:
      "Prezzo OpenRouter a 1.5K, la risoluzione che Genesis invia. Il listino a 2K è 0,10 $.",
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
    name: "GPT Image 2.5",
    role: "layout",
    blurb: "Il più preciso su cornici, bordi e copyspace centrale vuoto.",
    aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
    quality: "high",
    usdPerImage: 0.16,
    priceIsEstimate: true,
    priceNote:
      "OpenRouter fattura a token, non a immagine. 0,16 $ è la stima già usata a qualità alta, non un listino fisso.",
  },
  {
    id: "recraft/recraft-v4.1-flash",
    name: "Recraft V4.1 Flash",
    role: "illustration",
    blurb: "Illustrazione veloce, nello stesso stile Recraft a un prezzo più basso.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    usdPerImage: 0.007,
    priceNote: "Prezzo fisso OpenRouter per immagine, 19 ott 2026.",
  },
  {
    id: "black-forest-labs/flux-3-image-klein",
    name: "FLUX 3 Klein",
    role: "photo",
    blurb: "La variante economica di FLUX 3.",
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
    resolution: "1K",
    usdPerImage: 0.009,
    priceNote: "Prezzo fisso OpenRouter a 1K, 19 ott 2026.",
  },
  {
    id: "bytedance-seed/seedream-5-0-flash",
    name: "Seedream 5 Flash",
    role: "photo",
    blurb: "Foto veloci di Seedream, con rapporto esplicito.",
    aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "4:5", "5:4"],
    resolution: "1K",
    usdPerImage: 0.018,
    priceNote: "Prezzo fisso OpenRouter per immagine, 19 ott 2026.",
  },
  {
    id: "google/gemini-3.1-flash-image",
    name: "Nano Banana",
    role: "photo",
    blurb: "Gemini 3.1 Flash Image, la Nano Banana economica. Non è il tier Pro.",
    aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "4:1", "1:4"],
    resolution: "1K",
    usdPerImage: 0.067,
    priceIsEstimate: true,
    priceNote:
      "OpenRouter non ha un prezzo fisso: l'immagine in uscita costa 60 $ per milione di token. Google indica 1120 token a 1K, cioè circa 0,067 $ a immagine.",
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
