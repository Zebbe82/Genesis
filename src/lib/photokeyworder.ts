import sharp from "sharp";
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
  "Credito PhotoKeyworder esaurito. Ricarica il tuo account su photokeyworder.ai.";

export const PHOTOKEYWORDER_INVALID_KEY =
  "Chiave PhotoKeyworder non valida. Controlla la chiave su photokeyworder.ai.";

/** Documented field. 1 = multi-word keywords, 0 = single words. */
export function compoundKeywordsValue(compound: boolean): "0" | "1" {
  return compound ? "1" : "0";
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
    return "Non riesco a raggiungere PhotoKeyworder per controllare il token.";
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
    throw new PhotoKeyworderError("Manca il token PhotoKeyworder.", 401);
  }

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
