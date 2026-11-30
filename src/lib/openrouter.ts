import { setTimeout as sleep } from "node:timers/promises";
import { readOpenRouterAccounting, type AccountingObserver } from "./openrouter-accounting";
import { CHAT_MODEL, PEOPLE_CULL_CHAIN, cullChainFor } from "./models";
import { redactSecrets } from "./redact";
import { explicitAspectRatio } from "./ratios";
import { OPENROUTER_CREDIT_MESSAGE } from "./user-messages";

export { OPENROUTER_CREDIT_MESSAGE } from "./user-messages";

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
export async function openRouterKeyRejection(checkKeyLimit = false): Promise<string | null> {
  if (!openRouterConfigured()) return null;
  try {
    const response = await fetch(`${API}/key`, {
      headers: headers(),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 402 && checkKeyLimit) return OPENROUTER_CREDIT_MESSAGE;
    if (response.ok && checkKeyLimit) {
      const body = await response.json() as { data?: { limit_remaining?: unknown } };
      const remaining = body.data?.limit_remaining;
      return typeof remaining === "number" && remaining <= 0
        ? "This OpenRouter key has reached its spending limit. Increase the limit or use another key."
        : null;
    }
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

/** Account charge for a completed request, never a token-price estimate. */
export async function openRouterGenerationCharge(id: string): Promise<number> {
  if (!id || id.length > 300) throw new Error("Invalid OpenRouter generation ID");
  const response = await fetch(`${API}/generation?id=${encodeURIComponent(id)}`, { method: "GET", headers: headers(), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`OpenRouter accounting HTTP ${response.status}`);
  const payload = await response.json() as { data?: { total_cost?: unknown } };
  const cost = payload.data?.total_cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) throw new Error("OpenRouter has not published this charge yet");
  return cost;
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
  temperature?: number | null;
  timeoutMs?: number;
  maxTokens?: number;
  reasoning?: { enabled?: boolean; effort?: string; exclude?: boolean };
  requireModelParameters?: boolean;
  signal?: AbortSignal;
  onAccounting?: AccountingObserver;
}): Promise<string> {
  const body: Record<string, unknown> = {
    model: options.model ?? CHAT_MODEL,
    messages: [
      { role: "system", content: options.system },
      { role: "user", content: options.user },
    ],
  };
  if (options.temperature !== null) body.temperature = options.temperature ?? 0.4;
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (options.reasoning) body.reasoning = options.reasoning;
  if (options.requireModelParameters) body.provider = { require_parameters: true };

  const timeout = AbortSignal.timeout(options.timeoutMs ?? 90_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const requestHeaders = headers();
  const callId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const start = Date.now();
  const base = { callId, model: options.model ?? CHAT_MODEL, startedAt };
  options.onAccounting?.({ ...base, phase: "started" });
  let response: Response | undefined;
  let raw: string;
  try {
    response = await fetch(`${API}/chat/completions`, { method: "POST", headers: requestHeaders, body: JSON.stringify(body), signal });
    raw = await response.text();
  } catch (error) {
    options.onAccounting?.({ ...base, phase: "settled", durationMs: Date.now() - start,
      ...readOpenRouterAccounting(null, response?.headers.get("x-generation-id")),
      error: error instanceof Error ? redactSecrets(error.message) : "Transport failure" });
    throw error;
  }
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch { decoded = null; }
  options.onAccounting?.({ ...base, phase: "settled", durationMs: Date.now() - start,
    ...readOpenRouterAccounting(decoded, response.headers.get("x-generation-id")), error: response.ok ? null : `HTTP ${response.status}` });
  signal.throwIfAborted();
  if (!response.ok) throwOpenRouterFailure(response.status, redactSecrets(raw), "Lettura modello");
  const payload = decoded as {
    model?: string;
    error?: { message?: string };
    choices?: { message?: { content?: string | null } }[];
  } | null;
  if (!payload) throw new TransientProviderError("OpenRouter returned invalid JSON");
  if (payload.error?.message) throwOpenRouterFailure(200, redactSecrets(payload.error.message), "Lettura modello");
  if (options.requireModelParameters && options.model && payload.model !== options.model) {
    if (typeof payload.model !== "string") throw new Error("OpenRouter did not identify the judge for this comparison.");
    const datedRevision = payload.model.startsWith(options.model + "-") &&
      /^\d{4}-?\d{2}-?\d{2}$/.test(payload.model.slice(options.model.length + 1));
    if (!datedRevision) throw new Error("OpenRouter returned a different judge for this comparison.");
  }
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
      options.signal?.throwIfAborted();
      try {
        return await chatText({ ...options, model });
      } catch (error) {
        options.signal?.throwIfAborted();
        if (isOpenRouterCreditError(error) || isAbortError(error)) throw error;
        const message = error instanceof Error ? error.message : "";
        if (/\b401\b|\b403\b/.test(message)) throw error;
        last = error;
        const transient =
          error instanceof TransientProviderError ||
          error instanceof TypeError ||
          /429|500|502|503|504|empty|timeout|network|fetch/i.test(message);
        if (attempt < 2 && transient) {
          await sleep(providerBackoffMs(attempt), undefined, { signal: options.signal });
          continue;
        }
        break;
      }
    }
  }
  if (last instanceof Error && !/\{/.test(last.message)) throw last;
  throw new Error(TEMPORARY_PROVIDER_MESSAGE);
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

export class OpenRouterImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenRouterImageError";
  }
}

const IMAGE_GENERATION_TIMEOUT = 180_000;
const IMAGE_DOWNLOAD_TIMEOUT = 60_000;
const IMAGE_REQUEST_ATTEMPTS = 3;

type ImageGeneration = {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  quality?: string;
  signal?: AbortSignal;
};

async function requestImage(body: string, stop?: AbortSignal): Promise<
  { image: { b64_json?: string; url?: string } } | { retryAfter: string | null }
> {
  const timeout = AbortSignal.timeout(IMAGE_GENERATION_TIMEOUT);
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
  stop?.throwIfAborted();
  try {
    const response = await fetch(`${API}/images`, {
      method: "POST", headers: headers(), body, signal, redirect: "error",
    });
    const raw = await response.text();
    signal.throwIfAborted();
    if (!response.ok && openRouterCreditMessage(response.status, raw)) throw new OpenRouterCreditError();
    if (response.status === 429) return { retryAfter: response.headers.get("retry-after") };
    if (!response.ok) {
      throw new OpenRouterImageError(response.status >= 500
        ? `OpenRouter returned HTTP ${response.status}. Check your OpenRouter activity before resuming.`
        : `OpenRouter rejected the image request (HTTP ${response.status}).`);
    }
    const payload = JSON.parse(raw) as { error?: { message?: string }; data?: { b64_json?: string; url?: string }[] } | null;
    if (typeof payload?.error?.message === "string" && openRouterCreditMessage(200, payload.error.message)) {
      throw new OpenRouterCreditError();
    }
    const image = payload?.data?.[0];
    if (!image?.b64_json && !image?.url) {
      throw new OpenRouterImageError("OpenRouter did not return an image. Check your OpenRouter activity before resuming.");
    }
    return { image };
  } catch (error) {
    stop?.throwIfAborted();
    if (isOpenRouterCreditError(error) || error instanceof OpenRouterImageError) throw error;
    throw new OpenRouterImageError(timeout.aborted
      ? "OpenRouter image generation timed out after 3 minutes. Check your OpenRouter activity before resuming."
      : "The OpenRouter image request did not complete. Check your OpenRouter activity before resuming.");
  }
}

/** Once a generation succeeds, only retry retrieval of that result. */
async function downloadGeneratedImage(url: string, stop?: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT);
  const limit = stop ? AbortSignal.any([stop, timeout]) : timeout;
  for (let attempt = 0; attempt < IMAGE_REQUEST_ATTEMPTS; attempt += 1) {
    stop?.throwIfAborted();
    if (limit.aborted) break;
    const signal = AbortSignal.any([limit, AbortSignal.timeout(20_000)]);
    try {
      const response = await fetch(url, { signal });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        limit.throwIfAborted();
        if (bytes.length > 0) return bytes;
      } else {
        void response.body?.cancel().catch(() => undefined);
        if (!isTransientProviderStatus(response.status)) break;
      }
    } catch {
      stop?.throwIfAborted();
    }
    if (attempt + 1 < IMAGE_REQUEST_ATTEMPTS && !limit.aborted) {
      await sleep(providerBackoffMs(attempt), undefined, { signal: limit }).catch((error) => {
        if (!limit.aborted) throw error;
      });
    }
  }
  stop?.throwIfAborted();
  throw new OpenRouterImageError("OpenRouter generated the image, but Genesis could not download it. Check your OpenRouter activity before resuming.");
}

export async function generateImage(options: ImageGeneration): Promise<Buffer> {
  const body = JSON.stringify({
    model: options.modelId, prompt: options.prompt, aspect_ratio: explicitAspectRatio(options.aspectRatio), n: 1,
    ...(options.quality && options.quality.toLowerCase() !== "auto" ? { quality: options.quality } : {}),
  });
  for (let attempt = 0; attempt < IMAGE_REQUEST_ATTEMPTS; attempt += 1) {
    const result = await requestImage(body, options.signal);
    if ("image" in result) {
      const image = result.image;
      if (typeof image.b64_json === "string" && image.b64_json) return Buffer.from(image.b64_json, "base64");
      if (typeof image.url === "string" && image.url) return downloadGeneratedImage(image.url, options.signal);
      throw new OpenRouterImageError("OpenRouter returned an unusable image. Check your OpenRouter activity before resuming.");
    }
    if (attempt + 1 < IMAGE_REQUEST_ATTEMPTS) {
      await sleep(imageRetryDelayMs(result.retryAfter, attempt), undefined, { signal: options.signal });
    }
  }
  throw new OpenRouterImageError("OpenRouter is rate limiting this model. Wait a moment, then resume the batch.");
}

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

/** Compatibility lookup for other vision tasks; reviewImage uses the active judge directly. */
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
