import { CHAT_MODEL, CULL_MODEL_FALLBACK, CULL_MODEL_PREFERRED } from "./models";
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
    throw new Error(`Lettura modello ${response.status}: ${detail.slice(0, 300)}`);
  }

  const payload = (await response.json()) as {
    error?: { message?: string };
    choices?: { message?: { content?: string | null } }[];
  };
  if (payload.error?.message) throw new Error(redactSecrets(payload.error.message));
  const content = payload.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new Error("OpenRouter ha risposto vuoto");
  return content;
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

  const response = await fetch(`${API}/images`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });

  if (!response.ok) {
    const detail = redactSecrets(await response.text());
    throw new Error(`Generazione ${response.status}: ${detail.slice(0, 300)}`);
  }

  const payload = (await response.json()) as {
    error?: { message?: string };
    data?: { b64_json?: string; url?: string }[];
  };
  if (payload.error?.message) throw new Error(redactSecrets(payload.error.message));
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

let cullModelCache: { id: string; at: number } | null = null;

/** Prefer grok-4-fast when the user's key can call it. Otherwise Gemini Flash. */
export async function cullModelId(): Promise<string> {
  if (cullModelCache && Date.now() - cullModelCache.at < 10 * 60_000) {
    return cullModelCache.id;
  }
  let id = CULL_MODEL_FALLBACK;
  try {
    const response = await fetch(`${API}/models/${CULL_MODEL_PREFERRED}/endpoints`, {
      headers: headers(),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.ok) {
      const payload = (await response.json()) as {
        data?: { endpoints?: unknown[] };
      };
      if ((payload.data?.endpoints?.length ?? 0) > 0) id = CULL_MODEL_PREFERRED;
    }
  } catch {
    id = CULL_MODEL_FALLBACK;
  }
  cullModelCache = { id, at: Date.now() };
  return id;
}
