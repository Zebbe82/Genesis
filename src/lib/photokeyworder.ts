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
 * description, compound keywords, and no brand names. The published
 * examples return English metadata.
 */

const ENDPOINT = "https://api.photokeyworder.ai/v1/images/";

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
  form.append("compound_keywords", "1");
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
    throw new PhotoKeyworderError(
      redactSecrets(payload?.error || `Keywording ha risposto ${response.status}`),
      response.status,
      payload?.error_code,
    );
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

function readCredits(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["credits_left", "credits", "credit_balance", "balance"]) {
    const item = record[key];
    if (typeof item === "number" && Number.isFinite(item)) return Math.max(0, Math.floor(item));
    if (typeof item === "string" && /^\d+$/.test(item)) return Number(item);
  }
  if (record.data && typeof record.data === "object") return readCredits(record.data);
  return null;
}

let creditCache: { value: number; at: number } | null = null;

export function rememberPhotoKeyworderCredits(value: number | null): void {
  if (value == null || !Number.isFinite(value)) return;
  creditCache = { value: Math.max(0, Math.floor(value)), at: Date.now() };
}

/**
 * The published contract returns credits_left on the image endpoint.
 * A GET does not upload an image. One image costs one credit.
 */
export async function photoKeyworderCredits(): Promise<number> {
  if (creditCache && Date.now() - creditCache.at < 15_000) return creditCache.value;
  const token = photoKeyworderToken();
  if (!token) throw new PhotoKeyworderError("Manca il token PhotoKeyworder.", 401);

  const response = await fetch(ENDPOINT, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(20_000),
  });
  const payload = (await response.json().catch(() => null)) as unknown;
  if (response.status === 401 || response.status === 403) {
    throw new PhotoKeyworderError("Il token PhotoKeyworder non è valido.", response.status);
  }
  const credits = readCredits(payload);
  if (credits == null) {
    throw new PhotoKeyworderError("Non riesco a leggere il credito PhotoKeyworder.", response.status);
  }
  rememberPhotoKeyworderCredits(credits);
  return credits;
}
