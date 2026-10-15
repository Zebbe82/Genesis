import { CHAT_MODEL } from "./models";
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

function headers(): HeadersInit {
  const key = openRouterKey();
  if (!key) throw new Error("Generazione non disponibile sul server.");
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "http://127.0.0.1:4317",
    "X-Title": "Lotto",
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
  temperature?: number;
  timeoutMs?: number;
}): Promise<string> {
  const response = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model: CHAT_MODEL,
      temperature: options.temperature ?? 0.4,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    }),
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
  const body: Record<string, unknown> = {
    model: options.modelId,
    prompt: options.prompt,
    aspect_ratio: aspectRatio,
    n: 1,
  };
  if (options.resolution) body.resolution = options.resolution;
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
