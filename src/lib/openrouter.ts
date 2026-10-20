import { CHAT_MODEL, CULL_MODEL_FALLBACKS, CULL_MODEL_PREFERRED } from "./models";
import { redactSecrets } from "./redact";
import { explicitAspectRatio } from "./ratios";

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
    return text ? `OpenRouter ha rifiutato la chiave: ${text}` : "OpenRouter ha rifiutato la chiave.";
  }
  return text
    ? `OpenRouter non ha accettato la chiave (${status}): ${text}`
    : `OpenRouter non ha accettato la chiave (${status}).`;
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
    return "Non riesco a raggiungere OpenRouter per controllare la chiave.";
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
      | { type: "image_url"; image_url: { url: string } }
    >;

export async function chatText(options: {
  system: string;
  user: ChatContent;
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  reasoning?: { enabled?: boolean; effort?: string };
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

  const response = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 90_000),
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
  if (!content?.trim()) throw new Error("OpenRouter ha risposto vuoto");
  return content;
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

export async function generateImage(options: {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  resolution?: string;
  quality?: string;
}): Promise<Buffer> {
  const aspectRatio = explicitAspectRatio(options.aspectRatio);
  const resolution = outputResolution(options.resolution);
  const body: Record<string, unknown> = {
    model: options.modelId,
    prompt: options.prompt,
    aspect_ratio: aspectRatio,
    n: 1,
  };
  if (resolution) body.resolution = resolution;
  if (options.quality && options.quality.toLowerCase() !== "auto") {
    body.quality = options.quality;
  }

  let response: Response | null = null;
  for (let attempt = 0; attempt <= IMAGE_RATE_LIMIT_RETRIES; attempt += 1) {
    response = await fetch(`${API}/images`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
    if (response.status !== 429 || attempt === IMAGE_RATE_LIMIT_RETRIES) break;
    const retryAfter = response.headers.get("retry-after");
    await response.arrayBuffer().catch(() => null);
    await sleep(imageRetryDelayMs(retryAfter, attempt));
  }
  if (!response) throw new Error("Generazione non riuscita");

  if (!response.ok) {
    const detail = redactSecrets(await response.text());
    throwOpenRouterFailure(response.status, detail, "Generazione");
  }

  const payload = (await response.json()) as {
    error?: { message?: string };
    data?: { b64_json?: string; url?: string }[];
  };
  if (payload.error?.message) throwOpenRouterFailure(200, redactSecrets(payload.error.message), "Generazione");
  const item = payload.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item?.url) {
    const downloaded = await fetch(item.url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!downloaded.ok) throw new Error("Download immagine non riuscito");
    return Buffer.from(await downloaded.arrayBuffer());
  }
  throw new Error("OpenRouter non ha restituito un'immagine");
}

/** Refuses a 2K or 4K tier. The long side is applied later with sharp, capped at 1500. */
export function outputResolution(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const tier = value.trim();
  if (/^(2k|4k)$/i.test(tier)) {
    throw new Error("Questo controllo non genera a 2K.");
  }
  return tier;
}

export const OPENROUTER_CREDIT_MESSAGE =
  "Credito OpenRouter esaurito. Ricarica il tuo account su openrouter.ai/settings/credits per continuare.";

export class OpenRouterCreditError extends Error {
  constructor() {
    super(OPENROUTER_CREDIT_MESSAGE);
    this.name = "OpenRouterCreditError";
  }
}

/** 402, or a credit phrase, becomes the Italian sentence. The raw JSON stays out. */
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
  throw new Error(`${prefix} ${status}: ${redactSecrets(detail).slice(0, 300)}`);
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

/** Prefer Qwen3 VL. Then Haiku, then Gemini Flash Lite. */
export async function cullModelId(): Promise<string> {
  if (cullModelCache && Date.now() - cullModelCache.at < 10 * 60_000) {
    return cullModelCache.id;
  }
  const chain = [CULL_MODEL_PREFERRED, ...CULL_MODEL_FALLBACKS];
  let id = chain[chain.length - 1] ?? CULL_MODEL_PREFERRED;
  for (const candidate of chain) {
    if (await modelHasEndpoints(candidate)) {
      id = candidate;
      break;
    }
  }
  cullModelCache = { id, at: Date.now() };
  return id;
}
