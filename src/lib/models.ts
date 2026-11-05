import { explicitAspectRatio, ratioChoice } from "./ratios";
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
export const DEFAULT_MODEL_ID = "krea/krea-2-medium-turbo";

export type ModelSpeed = "Fast" | "Medium" | "Slow";

export type StockModel = {
  id: string;
  name: string;
  role: "photo" | "illustration" | "layout";
  blurb: string;
  speed: ModelSpeed;
  aspectRatios: readonly string[];
  resolution?: string;
  quality?: string;
  usdPerImage: number;
  /** True when OpenRouter has no flat per-image price and usdPerImage is a published estimate. */
  priceIsEstimate?: boolean;
  priceNote: string;
  /** Any ratio the planner asks for is sent as-is. Midjourney uses this. */
  acceptsAnyRatio?: boolean;
  /** Billed by the client's own subscription, not by an OpenRouter image price. */
  subscription?: boolean;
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
  const shown = model.priceIsEstimate ? `~${price}` : price;
  return `${model.name} · ${model.speed} · ${shown}`;
}

/**
 * OpenRouter lineup for 0.1.23, cheapest first.
 * Aspect ratios and resolutions are the integer values each OpenRouter
 * image endpoint actually accepts. Decimal ratios such as 19.5:9 are omitted.
 * Midjourney is a separate provider in the same menu, not a row in this price list.
 * A stored OpenRouter id that is not in this list falls back to Krea 2 Medium Turbo.
 */
export const MODELS: readonly StockModel[] = [
  {
    id: "openai/gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst",
    role: "photo",
    speed: "Medium",
    blurb: "The lowest-priced model in this lineup. OpenAI prices it by tokens.",
    aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
    usdPerImage: 0.009,
    priceIsEstimate: true,
    priceNote: "About $0.009 per image (Medium speed).",
  },
  {
    id: "krea/krea-2-medium-turbo",
    name: "Krea 2 Medium Turbo",
    role: "photo",
    speed: "Fast",
    blurb: "The default model. Krea accepts only 1K and these seven ratios.",
    aspectRatios: ["1:1", "4:3", "3:2", "16:9", "4:5", "2:3", "9:16"],
    resolution: "1K",
    usdPerImage: 0.015,
    priceIsEstimate: true,
    priceNote: "About $0.015 per image (Fast).",
  },
  {
    id: "qwen/qwen-image-2.1-turbo",
    name: "Qwen Image 2.1 Turbo",
    role: "photo",
    speed: "Fast",
    blurb: "Fast Qwen photos. The endpoint bills 2K at the same price as 1K.",
    aspectRatios: ["1:1", "1:2", "1:4", "2:1", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "9:16", "16:9"],
    resolution: "2K",
    usdPerImage: 0.018,
    priceIsEstimate: false,
    priceNote: "$0.018 per image at 2K (Fast).",
  },
  {
    id: "sourceful/riverflow-v2.5-fast",
    name: "Riverflow V2.5 Fast",
    role: "photo",
    speed: "Fast",
    blurb: "Fast Sourceful photos. Resolution is left to the endpoint default.",
    aspectRatios: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"],
    usdPerImage: 0.026,
    priceIsEstimate: false,
    priceNote: "$0.026 per image (Fast).",
  },
  {
    id: "qwen/qwen-image-3",
    name: "Qwen Image 3",
    role: "photo",
    speed: "Medium",
    blurb: "Qwen Image 3. The endpoint bills 2K at the same price as 1K.",
    aspectRatios: ["1:1", "1:2", "1:4", "2:1", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "9:16", "16:9"],
    resolution: "2K",
    usdPerImage: 0.03,
    priceIsEstimate: false,
    priceNote: "$0.030 per image at 2K (Medium speed).",
  },
  {
    id: "recraft/recraft-v4.1",
    name: "Recraft V4.1",
    role: "photo",
    speed: "Medium",
    blurb: "Recraft photos. The endpoint has no resolution control.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    usdPerImage: 0.035,
    priceIsEstimate: false,
    priceNote: "$0.035 per image (Medium speed).",
  },
  {
    id: "bytedance-seed/seedream-5-0-lite",
    name: "Seedream 5.0 Lite",
    role: "photo",
    speed: "Fast",
    blurb: "Fast Seedream photos. The endpoint accepts 2K or 4K, at the same price.",
    aspectRatios: ["1:1", "1:2", "2:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "9:20", "20:9", "9:21", "21:9"],
    resolution: "2K",
    usdPerImage: 0.035,
    priceIsEstimate: false,
    priceNote: "$0.035 per image (Fast).",
  },
  {
    id: "microsoft/mai-image-2.6",
    name: "Microsoft MAI-Image 2.6",
    role: "photo",
    speed: "Slow",
    blurb: "Microsoft's image model. The endpoint has no resolution control.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
    usdPerImage: 0.039,
    priceIsEstimate: true,
    priceNote: "About $0.039 per image (Slow).",
  },
  {
    id: "google/gemini-2.5-flash-image",
    name: "Nano Banana",
    role: "photo",
    speed: "Fast",
    blurb: "Gemini 2.5 Flash Image. The endpoint has no resolution control.",
    aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    usdPerImage: 0.039,
    priceIsEstimate: true,
    priceNote: "About $0.039 per image (Fast).",
  },
  {
    id: "x-ai/grok-imagine-image-2.0",
    name: "Grok Imagine 2.0",
    role: "photo",
    speed: "Medium",
    blurb: "xAI image model. Resolution stays at the endpoint default so the 2K price is not forced.",
    aspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:20", "20:9", "1:2", "2:1"],
    usdPerImage: 0.06,
    priceIsEstimate: false,
    priceNote: "$0.060 per image (Medium speed).",
  },
  {
    id: "google/gemini-3.1-flash-image",
    name: "Nano Banana 2",
    role: "photo",
    speed: "Fast",
    blurb: "Gemini 3.1 Flash Image. Resolution stays at the endpoint default.",
    aspectRatios: ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"],
    usdPerImage: 0.069,
    priceIsEstimate: true,
    priceNote: "About $0.069 per image (Fast).",
  },
] as const;

/** Client's own Midjourney subscription. Same menu as the OpenRouter models. */
export const MIDJOURNEY_MODEL_ID = "midjourney/v8";

export const MIDJOURNEY_MODEL: StockModel = {
  id: MIDJOURNEY_MODEL_ID,
  name: "Midjourney",
  role: "photo",
  speed: "Fast",
  blurb: "Your own Midjourney subscription. Each job returns four separate images.",
  aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
  acceptsAnyRatio: true,
  subscription: true,
  usdPerImage: 0,
  priceNote: "Uses your Midjourney subscription. Genesis does not send an API key.",
};

export function getModel(id: string): StockModel | undefined {
  if (id === MIDJOURNEY_MODEL_ID) return MIDJOURNEY_MODEL;
  return MODELS.find((model) => model.id === id);
}

/** A saved OpenRouter id that left the lineup becomes Krea 2 Medium Turbo. */
export function resolveModelId(id: string | null | undefined): string {
  return getModel(id ?? "")?.id ?? DEFAULT_MODEL_ID;
}

/**
 * Resolution sent to OpenRouter. Empty when the model has no resolution field,
 * so a model that does not accept one is not sent 1K, 1.5K, or 2K.
 * Qwen Image and Seedream Lite keep 2K, which their endpoints accept.
 */
export function generationTier(model: { resolution?: string } | undefined): string | undefined {
  const value = model?.resolution?.trim();
  return value ? value : undefined;
}

export function suggestModelId(_brief: Brief): string {
  return DEFAULT_MODEL_ID;
}

export function previewRatio(modelId: string, ratio: string) {
  const model = getModel(modelId);
  if (!model) {
    throw new Error("Unknown model");
  }
  if (model.acceptsAnyRatio) {
    const requested = explicitAspectRatio(ratio);
    return { requested, generated: requested, crop: false, far: false };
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
