import { CHAT_MODEL, PEOPLE_CULL_CHAIN, cullChainFor, generationTier, getModel } from "./models";
import { redactSecrets } from "./redact";
import { explicitAspectRatio, nearestRatio } from "./ratios";

const API = "https://openrouter.ai/api/v1";

export function openRouterKey(): string | null {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return key ? key : null;
}

export function openRouterConfigured(): boolean {
  return openRouterKey() != null;
}

/** Maps a GET /key result. 401/403 is a rejected key. This call does not generate an image. */
export function openRouterAuthFailure(status: number, detail: string): string | null {
  if (status >= 200 && status < 300) return null;
  const text = redactSecrets(detail).replace(/\s+/g, " ").trim().slice(0, 180);
  if (status === 401 || status === 403) {
    return text ? `OpenRouter rejected the API key: ${text}` : "OpenRouter rejected the API key.";
  }
  return text
    ? `OpenRouter did not accept the API key (${status}): ${text}`
    : `OpenRouter did not accept the API key (${status}).`;
}

/** Asks OpenRouter who the key is. No chat and no image. */
export async function openRouterKeyRejection(): Promise<string | null> {
  if (!openRouterConfigured()) return null;
  try {
    const response = await fetch(`${API}/key`, {
      headers: headers(),
      signal: AbortSignal.timeout(20_000),
    });
    const detail = response.ok ? "" : await response.text();
    return openRouterAuthFailure(response.status, detail);
  } catch {
    return "Cannot reach OpenRouter to check the API key.";
  }
}

function headers(): HeadersInit {
  const key = openRouterKey();
  if (!key) throw new Error("Manca la chiave OpenRouter.");
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "http://127.0.0.1",
    "X-Title": "Genesis",
  };
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("Risposta senza JSON");
  }
}

type ChatContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string; detail?: "high" | "low" | "auto" } }
    >;

/** Cheap models still in the lineup. Each retry uses that model's own ratio and resolution. */
export const IMAGE_FAILOVER_MODELS = [
  "krea/krea-2-medium-turbo",
  "qwen/qwen-image-2.1-turbo",
  "openai/gpt-image-2.5-sunburst",
  "sourceful/riverflow-v2.5-fast",
] as const;

/** Planning and metadata failover. QA itself uses cullChainFor, which depends on people. */
export const VISION_MODEL_CHAIN = [...PEOPLE_CULL_CHAIN, "google/gemini-3.1-flash-lite"] as const;

export const TEMPORARY_PROVIDER_MESSAGE =
  "Temporary provider error on OpenRouter. Retrying with next slot.";

/** First retry waits 1.5s, the second waits 3s. */
export function providerBackoffMs(attempt: number): number {
  return attempt <= 0 ? 1500 : 3000;
}

export function isTransientProviderStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

class TransientProviderError extends Error {
  constructor(message = "temporary") {
    super(message);
    this.name = "TransientProviderError";
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export async function chatText(options: {
  system: string;
  user: ChatContent;
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  reasoning?: { enabled?: boolean; effort?: string; exclude?: boolean };
  signal?: AbortSignal;
}): Promise<string> {
  const body: Record<string, unknown> = {
    model: options.model ?? CHAT_MODEL,
    temperature: options.temperature ?? 0.4,
    messages: [
      { role: "system", content: options.system },
      { role: "user", content: options.user },
    ],
  };
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (options.reasoning) body.reasoning = options.reasoning;

  const timeout = AbortSignal.timeout(options.timeoutMs ?? 90_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const detail = redactSecrets(await response.text());
    throwOpenRouterFailure(response.status, detail, "Lettura modello");
  }

  const payload = (await response.json()) as {
    error?: { message?: string };
    choices?: { message?: { content?: string | null } }[];
  };
  if (payload.error?.message) throwOpenRouterFailure(200, redactSecrets(payload.error.message), "Lettura modello");
  const content = payload.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new TransientProviderError("OpenRouter returned an empty response");
  return content;
}

/** Tries each model, with two backoff retries on a temporary failure, then the next model. */
export async function chatTextFailover(
  options: Parameters<typeof chatText>[0] & { models: readonly string[] },
): Promise<string> {
  const models = options.models.length > 0 ? options.models : [options.model ?? CHAT_MODEL];
  let last: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await chatText({ ...options, model });
      } catch (error) {
        if (isOpenRouterCreditError(error) || isAbortError(error)) throw error;
        const message = error instanceof Error ? error.message : "";
        if (/\b401\b|\b403\b/.test(message)) throw error;
        last = error;
        const transient =
          error instanceof TransientProviderError ||
          error instanceof TypeError ||
          /429|500|502|503|504|empty|timeout|network|fetch/i.test(message);
        if (attempt < 2 && transient) {
          await sleep(providerBackoffMs(attempt));
          continue;
        }
        break;
      }
    }
  }
  if (last instanceof Error && !/\{/.test(last.message)) throw last;
  throw new Error(TEMPORARY_PROVIDER_MESSAGE);
}

const IMAGE_RATE_LIMIT_RETRIES = 4;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait after an image 429. Header wins when it parses; otherwise 2s, 4s, 8s, 16s, capped at 30s. */
export function imageRetryDelayMs(
  retryAfter: string | null,
  attempt: number,
  now = Date.now(),
): number {
  const cap = 30_000;
  const floor = 1_000;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(cap, Math.max(floor, Math.round(seconds * 1000)));
    }
    const when = Date.parse(retryAfter);
    if (Number.isFinite(when)) return Math.min(cap, Math.max(floor, when - now));
  }
  return Math.min(cap, 2_000 * 2 ** Math.max(0, attempt));
}

async function generateImageOnce(options: {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  resolution?: string;
  quality?: string;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const body: Record<string, unknown> = {
    model: options.modelId,
    prompt: options.prompt,
    aspect_ratio: options.aspectRatio,
    n: 1,
  };
  if (options.resolution) body.resolution = options.resolution;
  if (options.quality && options.quality.toLowerCase() !== "auto") {
    body.quality = options.quality;
  }

  let response: Response;
  try {
    response = await fetch(`${API}/images`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal: options.signal ?? AbortSignal.timeout(180_000),
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new TransientProviderError(error instanceof Error ? error.message : "network");
  }

  if (!response.ok) {
    const detail = redactSecrets(await response.text());
    throwOpenRouterFailure(response.status, detail, "Generation");
  }

  const payload = (await response.json()) as {
    error?: { message?: string };
    data?: { b64_json?: string; url?: string }[];
  };
  if (payload.error?.message) throwOpenRouterFailure(200, redactSecrets(payload.error.message), "Generation");
  const item = payload.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item?.url) {
    const downloaded = await fetch(item.url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!downloaded.ok) throw new TransientProviderError("The image download failed");
    return Buffer.from(await downloaded.arrayBuffer());
  }
  throw new TransientProviderError("OpenRouter returned no image");
}

export async function generateImage(options: {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  resolution?: string;
  quality?: string;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const requestedAspect = explicitAspectRatio(options.aspectRatio);
  const chain = [options.modelId, ...IMAGE_FAILOVER_MODELS.filter((id) => id !== options.modelId)];
  for (const modelId of chain) {
    const model = getModel(modelId);
    const useRequested = modelId === options.modelId || !model;
    const aspectRatio =
      useRequested || !model
        ? requestedAspect
        : explicitAspectRatio(nearestRatio(requestedAspect, model.aspectRatios));
    const resolution = outputResolution(useRequested || !model ? options.resolution : generationTier(model));
    const quality = useRequested || !model ? options.quality : model.quality;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await generateImageOnce({ ...options, modelId, aspectRatio, resolution, quality });
      } catch (error) {
        if (isAbortError(error) || isOpenRouterCreditError(error)) throw error;
        const message = error instanceof Error ? error.message : "";
        if (/\b401\b|\b403\b/.test(message)) throw error;
        if (attempt < 2) await sleep(providerBackoffMs(attempt));
      }
    }
  }
  throw new Error(TEMPORARY_PROVIDER_MESSAGE);
}

/** Accepts only a tier the current image endpoints list. 1.5K is not one of them. */
export function outputResolution(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const tier = value.trim();
  if (/^512$/i.test(tier)) return "512";
  if (/^(1k|2k|4k)$/i.test(tier)) return tier.toUpperCase();
  throw new Error("This control does not generate at that resolution.");
}

export const OPENROUTER_CREDIT_MESSAGE =
  "OpenRouter credits are used up. Add credits at openrouter.ai/settings/credits to continue.";

export class OpenRouterCreditError extends Error {
  constructor() {
    super(OPENROUTER_CREDIT_MESSAGE);
    this.name = "OpenRouterCreditError";
  }
}

/** 402, or a credit phrase, becomes the English sentence. The raw JSON stays out. */
export function openRouterCreditMessage(status: number, detail: string): string | null {
  const text = detail.replace(/\s+/g, " ");
  if (status === 402 || /insufficient credits/i.test(text) || /openrouter_credits/i.test(text)) {
    return OPENROUTER_CREDIT_MESSAGE;
  }
  return null;
}

export function isOpenRouterCreditError(error: unknown): boolean {
  return (
    error instanceof OpenRouterCreditError ||
    (error instanceof Error && error.message === OPENROUTER_CREDIT_MESSAGE)
  );
}

function throwOpenRouterFailure(status: number, detail: string, prefix: string): never {
  if (openRouterCreditMessage(status, detail)) throw new OpenRouterCreditError();
  const message = `${prefix} ${status}: ${redactSecrets(detail).slice(0, 300)}`;
  if (isTransientProviderStatus(status) || status === 0) throw new TransientProviderError(message);
  throw new Error(message);
}

let cullModelCache: { id: string; at: number } | null = null;

async function modelHasEndpoints(id: string): Promise<boolean> {
  try {
    const response = await fetch(`${API}/models/${id}/endpoints`, {
      headers: headers(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return false;
    const payload = (await response.json()) as { data?: { endpoints?: unknown[] } };
    return (payload.data?.endpoints?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Default QA judge is Gemini 3.8 Flash. No People is chosen per image in reviewImage. */
export async function cullModelId(): Promise<string> {
  if (cullModelCache && Date.now() - cullModelCache.at < 10 * 60_000) {
    return cullModelCache.id;
  }
  const chain = cullChainFor("auto");
  let id = chain[chain.length - 1] ?? chain[0] ?? "google/gemini-3.8-flash";
  for (const candidate of chain) {
    if (await modelHasEndpoints(candidate)) {
      id = candidate;
      break;
    }
  }
  cullModelCache = { id, at: Date.now() };
  return id;
}
