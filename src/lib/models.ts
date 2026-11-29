import { imagePriceText, judgePriceText, type ModelPrice } from "./pricing";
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
 * Vision QA uses Carbon, with Astra only for technical failures.
 */
export const CHAT_MODEL = "google/gemini-2.5-flash";
/** Vision-capable test judges verified against OpenRouter on 16 Nov 2026. */
export type CullJudge = {
  model: string;
  label: string;
  shortLabel: string;
  supportsReasoning: boolean;
  supportsTemperature: boolean;
  experimental: boolean;
};
function judge(model: string, label: string, experimental = false, temperature = true): CullJudge {
  return { model, label, shortLabel: label, supportsReasoning: true, supportsTemperature: temperature, experimental };
}
export const CULL_JUDGES = {
  carbon: judge("google/gemini-4-carbon", "Carbon"),
  astra: judge("openai/gpt-6.2-astra", "GPT-6.2 Astra", false, false),
} as const;
export const ACTIVE_CULL_JUDGE = CULL_JUDGES.carbon;
export const BACKUP_CULL_JUDGE = CULL_JUDGES.astra;
export const PRIMARY_CULL_MODEL = ACTIVE_CULL_JUDGE.model;
export const CULL_MODEL_PREFERRED = PRIMARY_CULL_MODEL;
export const CULL_MODEL_LABEL = ACTIVE_CULL_JUDGE.label;
export const CULL_JUDGE_OPTIONS = Object.values(CULL_JUDGES);
export function getCullJudge(model: unknown): CullJudge | undefined {
  return CULL_JUDGE_OPTIONS.find((item) => item.model === model);
}
export function resolveCullJudgeId(_model: unknown): string {
  // Old preferences and imported batches cannot select a production judge.
  return PRIMARY_CULL_MODEL;
}
export function judgeMenuLabel(item: CullJudge, price?: ModelPrice): string {
  return `${item.shortLabel}${item.experimental ? " · experimental" : ""} · ${judgePriceText(price)}`;
}

/** The same fixed model pair is used for related vision tasks. */
export const CULL_MODEL_FALLBACKS = [
  BACKUP_CULL_JUDGE.model,
] as const;

export const OBJECT_CULL_CHAIN = [PRIMARY_CULL_MODEL, ...CULL_MODEL_FALLBACKS] as const;

/** Same compatibility chain for people and object batches. */
export const PEOPLE_CULL_CHAIN = OBJECT_CULL_CHAIN;

export function isNoPeople(people: string | null | undefined): boolean {
  return people === "none" || people === "no_people";
}

/** The active judge is first for every people setting. */
export function cullChainFor(_people: string | null | undefined): readonly string[] {
  return PEOPLE_CULL_CHAIN;
}

export function cullModelLabel(_people: string | null | undefined): string {
  return CULL_MODEL_LABEL;
}
export const DEFAULT_MODEL_ID = "qwen/qwen-image-2.1-turbo";

export type ModelSpeed = "Fast" | "Medium" | "Slow";

export type StockModel = {
  id: string;
  name: string;
  role: "photo" | "illustration" | "layout";
  blurb: string;
  speed: ModelSpeed;
  aspectRatios: readonly string[];
  quality?: string;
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

export function modelMenuLabel(model: StockModel, price?: ModelPrice): string {
  return `${model.name} · ${imagePriceText(price)}`;
}

/**
 * OpenRouter image lineup. Runtime menus sort API prices within comparable units.
 * Aspect ratios are values each OpenRouter image endpoint accepts.
 * Midjourney has a separate provider control and is not part of this price list.
 * A stored OpenRouter id that is not in this list falls back to Qwen Image 2.1 Turbo.
 */
export const MODELS: readonly StockModel[] = [
  {
    id: "openai/gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst",
    role: "photo",
    speed: "Medium",
    blurb: "OpenAI image generation, billed by tokens.",
    aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
  },
  {
    id: "qwen/qwen-image-2.1-turbo",
    name: "Qwen Image 2.1 Turbo",
    role: "photo",
    speed: "Fast",
    blurb: "The default model for stock photos.",
    aspectRatios: ["1:1", "1:2", "1:4", "2:1", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "9:16", "16:9"],
  },
  {
    id: "qwen/qwen-image-3",
    name: "Qwen Image 3",
    role: "photo",
    speed: "Medium",
    blurb: "Qwen Image 3.",
    aspectRatios: ["1:1", "1:2", "1:4", "2:1", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "9:16", "16:9"],
  },
  {
    id: "x-ai/grok-imagine-image-2.0",
    name: "Grok Imagine 2.0",
    role: "photo",
    speed: "Medium",
    blurb: "xAI image model.",
    aspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:20", "20:9", "1:2", "2:1"],
  },
  {
    id: "google/gemini-3.1-flash-image",
    name: "Nano Banana 2",
    role: "photo",
    speed: "Fast",
    blurb: "Gemini 3.1 Flash Image. Resolution stays at the endpoint default.",
    aspectRatios: ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"],
  },
  {
    id: "microsoft/mai-image-2.7-flash",
    name: "MAI-Image-2.7 Flash",
    role: "photo",
    speed: "Fast",
    blurb: "Microsoft AI image generation, billed by tokens.",
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
  },
] as const;

/** Client's own Midjourney subscription, selected separately from OpenRouter models. */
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
};

export function getModel(id: string): StockModel | undefined {
  if (id === MIDJOURNEY_MODEL_ID) return MIDJOURNEY_MODEL;
  return MODELS.find((model) => model.id === id);
}

/** A saved OpenRouter id that left the lineup becomes Qwen Image 2.1 Turbo. */
export function resolveModelId(id: string | null | undefined): string {
  return getModel(id ?? "")?.id ?? DEFAULT_MODEL_ID;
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
