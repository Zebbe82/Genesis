import { ratioChoice } from "./ratios";
import type { Brief } from "./types";

export const SAFETY_MULTIPLIER = 3;
export const MAX_TARGET = 1000;

/** Attempts allowed for a batch. Large targets stay at 3×; tiny ones still have room to recover. */
export function attemptBudget(targetCount: number): number {
  const target = Math.max(0, Math.floor(targetCount));
  return Math.max(target * SAFETY_MULTIPLIER, target + 10);
}

/**
 * Chat model for brief parsing and prompt planning.
 * Vision QA uses Gemini 4 Argon first. Weaker models run only if Argon errors or is cut off.
 */
export const CHAT_MODEL = "google/gemini-2.5-flash";
export const PRIMARY_CULL_MODEL = "google/gemini-4-argon";
export const CULL_MODEL_PREFERRED = PRIMARY_CULL_MODEL;
export const CULL_MODEL_LABEL = "Gemini 4 Argon";
export const GEMINI_CULL_LABEL = "Gemini 4 Argon";

/** Failover after Argon. A successful Argon verdict is never overruled by these. */
export const CULL_MODEL_FALLBACKS = [
  "google/gemini-3.8-flash",
  "qwen/qwen3-vl-235b-a22b-instruct",
  "openai/gpt-5.4-mini",
  "openai/gpt-5.6-luna",
  "anthropic/claude-haiku-5.5",
] as const;

export const OBJECT_CULL_CHAIN = [PRIMARY_CULL_MODEL, ...CULL_MODEL_FALLBACKS] as const;

/** Same chain for people and object batches. Argon is always first. */
export const PEOPLE_CULL_CHAIN = OBJECT_CULL_CHAIN;

export function isNoPeople(people: string | null | undefined): boolean {
  return people === "none" || people === "no_people";
}

/** Argon first for every people setting. The argument is kept for callers. */
export function cullChainFor(_people: string | null | undefined): readonly string[] {
  return PEOPLE_CULL_CHAIN;
}

export function cullModelLabel(_people: string | null | undefined): string {
  return GEMINI_CULL_LABEL;
}
/**
 * Published estimate for one culling look, not added to the image price.
 * Gemini 4 Argon is about $2/M input and $10/M output, ~$0.005 per check.
 */
export const CULL_USD_PER_CHECK = 0.005;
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
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 3,
    maximumFractionDigits: 4,
  }).format(value);
}

export function modelMenuLabel(model: StockModel): string {
  const price = formatUsd(model.usdPerImage);
  return model.priceIsEstimate ? `${model.name} · ~${price}` : `${model.name} · ${price}`;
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
    blurb: "The default model. Inexpensive photos, with an explicit aspect ratio.",
    aspectRatios: FLUX_RATIOS,
    resolution: "1K",
    usdPerImage: 0.008,
    priceIsEstimate: true,
    priceNote: "About $0.008 per image, at 1K.",
  },
  {
    id: "recraft/recraft-v4.1-flash",
    name: "Recraft V4.1 Flash",
    role: "photo",
    blurb: "Inexpensive photos in the Recraft style, with an explicit aspect ratio.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    usdPerImage: 0.007,
    priceIsEstimate: true,
    priceNote: "About $0.007 per image.",
  },
  {
    id: "openai/gpt-5-image-mini",
    name: "GPT-5 Image Mini",
    role: "photo",
    blurb: "The small OpenAI model, for photos and simple scenes.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.012,
    priceIsEstimate: true,
    priceNote: "About $0.012 per image.",
  },
  {
    id: "black-forest-labs/flux.2-klein-4b",
    name: "FLUX.2 Klein 4B",
    role: "photo",
    blurb: "The smaller Klein variant of FLUX.2.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.014,
    priceIsEstimate: true,
    priceNote: "About $0.014 per image.",
  },
  {
    id: "krea/krea-2-medium-turbo",
    name: "Krea 2 Medium Turbo",
    role: "photo",
    blurb: "Krea in the medium, fast version.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.015,
    priceIsEstimate: true,
    priceNote: "About $0.015 per image.",
  },
  {
    id: "bytedance-seed/seedream-5-0-flash",
    name: "Seedream 5.0 Flash",
    role: "photo",
    blurb: "Fast Seedream photos, with an explicit aspect ratio.",
    aspectRatios: COMMON_RATIOS,
    resolution: "1K",
    usdPerImage: 0.018,
    priceIsEstimate: true,
    priceNote: "About $0.018 per image, at 1K.",
  },
  {
    id: "qwen/qwen-image-2.1-turbo",
    name: "Qwen Image 2.1 Turbo",
    role: "photo",
    blurb: "Qwen Image in the turbo version.",
    aspectRatios: COMMON_RATIOS,
    usdPerImage: 0.018,
    priceIsEstimate: true,
    priceNote: "About $0.018 per image.",
  },
  {
    id: "google/gemini-2.5-flash-image",
    name: "Nano Banana",
    role: "photo",
    blurb: "Gemini 2.5 Flash Image, Nano Banana.",
    aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    usdPerImage: 0.039,
    priceIsEstimate: true,
    priceNote: "About $0.039 per image.",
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
    throw new Error("Unknown model");
  }
  return ratioChoice(ratio, model.aspectRatios);
}

export function estimateCost(modelId: string, targetCount: number) {
  const model = getModel(modelId);
  if (!model) {
    throw new Error("Unknown model");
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
