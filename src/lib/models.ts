import { ratioChoice } from "./ratios";
import type { Brief } from "./types";

export const SAFETY_MULTIPLIER = 3;
export const MAX_TARGET = 250;

/**
 * Chat model for brief parsing and prompt planning.
 * Culling prefers Qwen3 VL, then Haiku, then a Gemini Flash Lite.
 */
export const CHAT_MODEL = "google/gemini-2.5-flash";
export const CULL_MODEL_PREFERRED = "qwen/qwen3-vl-235b-a22b-instruct";
export const CULL_MODEL_FALLBACKS = [
  "anthropic/claude-haiku-5.5",
  "google/gemini-3.1-flash-lite",
  "google/gemini-2.5-flash-lite",
] as const;
/** Published estimate for one culling look, not added to the image price. */
export const CULL_USD_PER_CHECK = 0.0005;
export const DEFAULT_MODEL_ID = "black-forest-labs/flux-3-image-klein";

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

const FLUX_RATIOS = [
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
] as const;

const COMMON_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "4:5", "5:4"] as const;

/**
 * Low-cost OpenRouter image lineup. Prices are the estimates agreed for 0.1.13.
 * A stored id that is not in this list falls back to FLUX 3 Klein.
 */
export const MODELS: readonly StockModel[] = [
  {
    id: "black-forest-labs/flux-3-image-klein",
    name: "FLUX 3 Klein",
    role: "photo",
    blurb: "Il modello predefinito. Foto economiche, con rapporto esplicito.",
    aspectRatios: FLUX_RATIOS,
    resolution: "1K",
    usdPerImage: 0.008,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,008 $ a immagine, a 1K.",
  },
  {
    id: "recraft/recraft-v4.1-flash",
    name: "Recraft V4.1 Flash",
    role: "photo",
    blurb: "Foto economiche nello stile Recraft, con rapporto esplicito.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    usdPerImage: 0.007,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,007 $ a immagine.",
  },
  {
    id: "openai/gpt-5-image-mini",
    name: "GPT-5 Image Mini",
    role: "photo",
    blurb: "Il modello OpenAI piccolo, per foto e scene semplici.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.012,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,012 $ a immagine.",
  },
  {
    id: "black-forest-labs/flux.2-klein-4b",
    name: "FLUX.2 Klein 4B",
    role: "photo",
    blurb: "La variante Klein più piccola di FLUX.2.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.014,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,014 $ a immagine.",
  },
  {
    id: "krea/krea-2-medium-turbo",
    name: "Krea 2 Medium Turbo",
    role: "photo",
    blurb: "Krea in versione media e veloce.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.015,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,015 $ a immagine.",
  },
  {
    id: "bytedance-seed/seedream-5-0-flash",
    name: "Seedream 5.0 Flash",
    role: "photo",
    blurb: "Foto veloci di Seedream, con rapporto esplicito.",
    aspectRatios: COMMON_RATIOS,
    resolution: "1K",
    usdPerImage: 0.018,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,018 $ a immagine, a 1K.",
  },
  {
    id: "qwen/qwen-image-2.1-turbo",
    name: "Qwen Image 2.1 Turbo",
    role: "photo",
    blurb: "Qwen Image nella versione turbo.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.018,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,018 $ a immagine.",
  },
  {
    id: "google/gemini-2.5-flash-image",
    name: "Nano Banana",
    role: "photo",
    blurb: "Gemini 2.5 Flash Image, la Nano Banana.",
    aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    usdPerImage: 0.039,
    priceIsEstimate: true,
    priceNote: "Stima circa 0,039 $ a immagine.",
  },
] as const;

export function getModel(id: string): StockModel | undefined {
  return MODELS.find((model) => model.id === id);
}

/** A saved id that left the lineup becomes FLUX 3 Klein. */
export function resolveModelId(id: string | null | undefined): string {
  return getModel(id ?? "")?.id ?? DEFAULT_MODEL_ID;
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

export function suggestModelId(_brief: Brief): string {
  return DEFAULT_MODEL_ID;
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
    cullPerCheck: CULL_USD_PER_CHECK,
  };
}
