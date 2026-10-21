import sharp from "sharp";
import { chatTextFailover, extractJson, isTransientProviderStatus, openRouterConfigured, VISION_MODEL_CHAIN } from "./openrouter";
import { redactSecrets } from "./redact";

/**
 * PhotoKeyworder image keywording client.
 * Contract: https://api.photokeyworder.ai/docs/
 * POST https://api.photokeyworder.ai/v1/images/
 * Authorization: Bearer PHOTOKEYWORDER_API_TOKEN
 * multipart/form-data, either `url` or base64 `data` + `mime_type`.
 *
 * The public contract has no upscaler field and no language field.
 * Stock defaults below ask for a short English-style title, a medium
 * description, and no brand names. `compound_keywords` is the documented
 * integer: 1 multi-word keywords, 0 single words. Genesis defaults to 0.
 */

const ENDPOINT = "https://api.photokeyworder.ai/v1/images/";

export const PHOTOKEYWORDER_CREDIT_MESSAGE =
  "PhotoKeyworder credits are used up. Add credits at photokeyworder.ai.";

export const PHOTOKEYWORDER_INVALID_KEY =
  "PhotoKeyworder API key is not valid. Check the key at photokeyworder.ai.";

/** Documented field. 1 = multi-word keywords, 0 = single words. */
export function compoundKeywordsValue(compound: boolean): "0" | "1" {
  return compound ? "1" : "0";
}

/** Three retries after the first attempt: 2s, 4s, then 7s. */
export const PK_RETRY_DELAYS_MS = [2000, 4000, 7000] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Single words when compound is off. At most `limit` unique keywords. */
export function shapeKeywords(words: readonly string[], compound: boolean, limit = 40): string[] {
  const seen = new Set<string>();
  const shaped: string[] = [];
  for (const word of words) {
    const parts = compound ? [word.trim()] : word.split(/[^A-Za-z0-9+-]+/).filter(Boolean);
    for (const part of parts) {
      const key = part.trim();
      if (!key) continue;
      const id = key.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      shaped.push(key);
      if (shaped.length === limit) return shaped;
    }
  }
  return shaped;
}

export type PhotoKeyworderMetadata = {
  title: string;
  description: string;
  keywords: string[];
  creditsLeft: number | null;
  generationId: string | null;
};

export class PhotoKeyworderError extends Error {
  status: number;
  errorCode?: number;

  constructor(message: string, status: number, errorCode?: number) {
    super(message);
    this.name = "PhotoKeyworderError";
    this.status = status;
    this.errorCode = errorCode;
  }
}

export function photoKeyworderToken(): string | null {
  const token = process.env.PHOTOKEYWORDER_API_TOKEN?.trim();
  return token ? token : null;
}

export function photoKeyworderConfigured(): boolean {
  return photoKeyworderToken() != null;
}

/**
 * Maps a PhotoKeyworder response that carried no image.
 * 400/422 means the token was accepted and the body was incomplete, so no credit is spent.
 * 401/403, or an invalid-key message, is a rejected token.
 */
export function photoKeyworderAuthFailure(status: number, detail: string): string | null {
  const text = redactSecrets(detail).replace(/\s+/g, " ").trim().slice(0, 180);
  if (status === 401 || status === 403 || /invalid api key/i.test(text)) {
    return PHOTOKEYWORDER_INVALID_KEY;
  }
  if (status === 400 || status === 422 || (status >= 200 && status < 300)) return null;
  return text
    ? `PhotoKeyworder non ha accettato il token: ${text}`
    : `PhotoKeyworder non ha accettato il token (${status}).`;
}

/** POST /v1/images/ with an empty form. No file, so this cannot keyword an image. */
export async function probePhotoKeyworderToken(token: string): Promise<string | null> {
  const trimmed = token.trim();
  if (!trimmed) return PHOTOKEYWORDER_INVALID_KEY;
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${trimmed}` },
      body: new FormData(),
      signal: AbortSignal.timeout(20_000),
    });
    const raw = await response.text();
    let detail = raw;
    try {
      const payload = JSON.parse(raw) as { error?: string };
      if (typeof payload.error === "string") detail = payload.error;
    } catch {
      detail = raw;
    }
    return photoKeyworderAuthFailure(response.status, response.ok ? "" : detail);
  } catch {
    return "Cannot reach PhotoKeyworder to check the API key.";
  }
}

export async function photoKeyworderKeyRejection(): Promise<string | null> {
  const token = photoKeyworderToken();
  if (!token) return null;
  return probePhotoKeyworderToken(token);
}

async function uploadJpeg(jpeg: Buffer): Promise<Buffer> {
  const meta = await sharp(jpeg, { failOn: "none" }).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const longEdge = Math.max(width, height);
  let pipeline = sharp(jpeg, { failOn: "none" });
  if (longEdge > 1500) {
    pipeline = pipeline.resize({
      width: width >= height ? 1500 : undefined,
      height: height > width ? 1500 : undefined,
      fit: "inside",
    });
  }

  let quality = 82;
  let output = await pipeline.jpeg({ quality }).toBuffer();
  while (output.length > 1_000_000 && quality > 52) {
    quality -= 8;
    output = await sharp(output).jpeg({ quality }).toBuffer();
  }
  if (output.length > 20 * 1024 * 1024) {
    throw new PhotoKeyworderError("Immagine oltre il limite di 20 MB", 413);
  }
  return output;
}

function keywordList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export async function keywordImage(input: {
  jpeg: Buffer;
  filename: string;
  suggestion?: string;
  compoundKeywords?: boolean;
}): Promise<PhotoKeyworderMetadata> {
  const token = photoKeyworderToken();
  if (!token) {
    throw new PhotoKeyworderError("The PhotoKeyworder API key is missing.", 401);
  }

  let last: unknown = null;
  for (let attempt = 0; attempt < PK_RETRY_DELAYS_MS.length + 1; attempt += 1) {
    try {
      return await keywordImageOnce(input, token);
    } catch (error) {
      last = error;
      const status = error instanceof PhotoKeyworderError ? error.status : 0;
      const message = error instanceof Error ? error.message : "";
      if (status === 401 || status === 403) throw error;
      if (message === PHOTOKEYWORDER_CREDIT_MESSAGE) throw error;
      const retryable =
        !(error instanceof PhotoKeyworderError) || isTransientProviderStatus(status) || status === 0;
      if (!retryable) throw error;
      if (attempt < PK_RETRY_DELAYS_MS.length) {
        await sleep(PK_RETRY_DELAYS_MS[attempt] ?? 7000);
        continue;
      }
    }
  }
  try {
    return await fallbackMetadata(input);
  } catch (error) {
    if (error instanceof PhotoKeyworderError) throw error;
    const message = last instanceof Error ? last.message : "PhotoKeyworder is unreachable.";
    throw new PhotoKeyworderError(redactSecrets(message).slice(0, 300), 503);
  }
}

async function keywordImageOnce(
  input: {
    jpeg: Buffer;
    filename: string;
    suggestion?: string;
    compoundKeywords?: boolean;
  },
  token: string,
): Promise<PhotoKeyworderMetadata> {
  const prepared = await uploadJpeg(input.jpeg);
  const form = new FormData();
  form.append("data", prepared.toString("base64"));
  form.append("mime_type", "image/jpeg");
  form.append("filename", input.filename);
  if (input.suggestion?.trim()) {
    form.append("suggestion", input.suggestion.trim().slice(0, 400));
  }
  form.append("min_keywords", "25");
  form.append("max_keywords", "45");
  form.append("desc_length", "1");
  form.append("title_mode", "0");
  form.append("disambiguate", "0");
  form.append("compound_keywords", compoundKeywordsValue(input.compoundKeywords === true));
  form.append("gps", "0");
  form.append("avoid_brands", "1");
  form.append("lowercase", "0");
  form.append("convert_special_chars", "0");

  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal: AbortSignal.timeout(90_000),
  });

  const payload = (await response.json().catch(() => null)) as {
    success?: boolean;
    title?: string;
    description?: string;
    keywords?: unknown;
    credits_left?: number;
    generation_id?: string;
    error?: string;
    error_code?: number;
  } | null;

  if (!response.ok || !payload || payload.success === false) {
    const reported = payload?.error ?? "";
    const noCredits =
      response.status === 402 || payload?.credits_left === 0 || /credit/i.test(reported);
    const message = noCredits
      ? PHOTOKEYWORDER_CREDIT_MESSAGE
      : reported || `Keywording ha risposto ${response.status}`;
    throw new PhotoKeyworderError(redactSecrets(message), response.status, payload?.error_code);
  }

  const title = payload.title?.trim() ?? "";
  const description = payload.description?.trim() ?? "";
  const keywords = keywordList(payload.keywords);
  if (!title || keywords.length === 0) {
    throw new PhotoKeyworderError("Risposta senza titolo o parole chiave", 502);
  }
  if (typeof payload.credits_left === "number") {
    rememberPhotoKeyworderCredits(payload.credits_left);
  }

  return {
    title,
    description: description || title,
    keywords,
    creditsLeft:
      typeof payload.credits_left === "number" ? payload.credits_left : null,
    generationId: payload.generation_id ?? null,
  };
}

async function fallbackMetadata(input: {
  jpeg: Buffer;
  suggestion?: string;
  compoundKeywords?: boolean;
}): Promise<PhotoKeyworderMetadata> {
  if (!openRouterConfigured()) {
    throw new PhotoKeyworderError(
      "PhotoKeyworder is unreachable and OpenRouter is not available for metadata backup.",
      503,
    );
  }
  const preview = await sharp(input.jpeg, { failOn: "none" })
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  const compound = input.compoundKeywords === true;
  const text = await chatTextFailover({
    models: VISION_MODEL_CHAIN,
    temperature: 0.2,
    maxTokens: 900,
    timeoutMs: 45_000,
    system: `Return JSON only. {"title":"short stock title","description":"one or two sentences","keywords":["keyword"]}
Write agency-ready English stock metadata. No brand names. No camera settings.
Provide exactly 40 keywords.
${compound ? "Keywords may be short compound phrases." : "Each keyword is one English word, with no spaces."}`,
    user: [
      {
        type: "text",
        text: `Theme hint: ${input.suggestion?.trim() || "none"}. compound_keywords=${compound ? "1" : "0"}.`,
      },
      {
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}`, detail: "high" },
      },
    ],
  });
  const parsed = extractJson(text) as { title?: unknown; description?: unknown; keywords?: unknown };
  const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
  const description = typeof parsed.description === "string" ? parsed.description.trim() : title;
  const keywords = shapeKeywords(keywordList(parsed.keywords), compound, 40);
  if (!title || keywords.length < 8) {
    throw new PhotoKeyworderError(
      "PhotoKeyworder is unreachable and the metadata backup did not return a title and keywords.",
      502,
    );
  }
  return {
    title,
    description: description || title,
    keywords,
    creditsLeft: null,
    generationId: null,
  };
}

let creditCache: number | null = null;

export function rememberPhotoKeyworderCredits(value: number | null): void {
  if (value == null || !Number.isFinite(value)) return;
  creditCache = Math.max(0, Math.floor(value));
}

/**
 * The published docs have one endpoint, POST /v1/images/.
 * credits_left is a field on that response, after an image is processed.
 * There is no balance call. The account dashboard is where the balance is shown.
 */
export function knownPhotoKeyworderCredits(): number | null {
  return creditCache;
}
