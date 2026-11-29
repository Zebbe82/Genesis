import { setTimeout as sleep } from "node:timers/promises";
import sharp from "sharp";
import { chatTextFailover, extractJson, isTransientProviderStatus, openRouterConfigured, VISION_MODEL_CHAIN } from "./openrouter";
import { redactSecrets } from "./redact";
import type { KeywordingOptions } from "./keywording-options";
import { keywordConnectionId, readPhotoKeyworderSession, type PhotoKeyworderCredential } from "./photokeyworder-credentials";

/**
 * PhotoKeyworder image keywording client.
 * Contract: https://api.photokeyworder.ai/docs/
 * POST https://api.photokeyworder.ai/v1/images/
 * Authorization: Bearer PHOTOKEYWORDER_API_TOKEN
 * multipart/form-data, either `url` or base64 `data` + `mime_type`.
 *
 * The public contract has no upscaler field and no language field.
 * Each batch supplies its saved metadata preferences.
 */

const ENDPOINT = "https://api.photokeyworder.ai/v1/images/";
const CREDITS_ENDPOINT = "https://api.photokeyworder.ai/v1/account/credits.php";
const RECONNECT = "Your PhotoKeyworder connection was revoked. Connect your account again.";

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

export async function photoKeyworderConfigured(): Promise<boolean> {
  return (await readPhotoKeyworderSession()).state === "connected";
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
    ? `PhotoKeyworder could not verify the API key: ${text}`
    : `PhotoKeyworder could not verify the API key (${status}).`;
}

/** POST /v1/images/ with an empty form. No file, so this cannot keyword an image. */
export async function probePhotoKeyworderToken(token: string): Promise<string | null> {
  const trimmed = token.trim();
  if (!trimmed) return PHOTOKEYWORDER_INVALID_KEY;
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${trimmed}` },
      redirect: "error",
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
    return photoKeyworderAuthFailure(response.status, detail.replaceAll(trimmed, "[redacted]"));
  } catch {
    return "Cannot reach PhotoKeyworder to check the API key.";
  }
}

export async function photoKeyworderKeyRejection(): Promise<string | null> {
  const session = await readPhotoKeyworderSession();
  if (session.state !== "connected") return null;
  const balance = await readBalance(session);
  if (balance.state === "revoked") return RECONNECT;
  if (balance.state === "available" || balance.verifiedKey) return null;
  return probePhotoKeyworderToken(session.key);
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

type KeywordImageRequest = {
  jpeg: Buffer;
  filename: string;
  suggestion?: string;
  options: KeywordingOptions;
};

export async function keywordImage(input: KeywordImageRequest, delivery?: {
  credential: PhotoKeyworderCredential;
  dispatchSignal: AbortSignal;
}): Promise<PhotoKeyworderMetadata> {
  const session = delivery?.credential ?? await readPhotoKeyworderSession();
  if (session.state !== "connected") {
    throw new PhotoKeyworderError("The PhotoKeyworder API key is missing.", 401);
  }
  const token = session.key;
  const id = keywordConnectionId(session);
  const checkDispatch = () => {
    delivery?.dispatchSignal.throwIfAborted();
    if (balances.get(id)?.value.state === "revoked") throw new PhotoKeyworderError(RECONNECT, 401);
  };

  let last: unknown = null;
  for (let attempt = 0; attempt < PK_RETRY_DELAYS_MS.length + 1; attempt += 1) {
    try {
      checkDispatch();
      return await keywordImageOnce(input, token, id, checkDispatch);
    } catch (error) {
      last = error;
      const status = error instanceof PhotoKeyworderError ? error.status : 0;
      const message = error instanceof Error ? error.message : "";
      if (status === 401 || status === 403) throw error;
      delivery?.dispatchSignal.throwIfAborted();
      if (message === PHOTOKEYWORDER_CREDIT_MESSAGE) throw error;
      const retryable =
        !(error instanceof PhotoKeyworderError) || isTransientProviderStatus(status) || status === 0;
      if (!retryable) throw error;
      if (attempt < PK_RETRY_DELAYS_MS.length) {
        await sleep(PK_RETRY_DELAYS_MS[attempt] ?? 7000, undefined, { signal: delivery?.dispatchSignal });
        continue;
      }
    }
  }
  try {
    checkDispatch();
    return await fallbackMetadata(input, checkDispatch);
  } catch (error) {
    if (error instanceof PhotoKeyworderError) throw error;
    const message = last instanceof Error ? last.message : "PhotoKeyworder is unreachable.";
    throw new PhotoKeyworderError(redactSecrets(message.replaceAll(token, "[redacted]")).slice(0, 300), 503);
  }
}

async function keywordImageOnce(
  input: KeywordImageRequest,
  token: string,
  id: string,
  checkDispatch: () => void,
): Promise<PhotoKeyworderMetadata> {
  const prepared = await uploadJpeg(input.jpeg);
  const form = new FormData();
  form.append("data", prepared.toString("base64"));
  form.append("mime_type", "image/jpeg");
  form.append("filename", input.filename);
  if (input.suggestion?.trim()) {
    form.append("suggestion", input.suggestion.trim().slice(0, 400));
  }
  const options = input.options;
  form.append("min_keywords", String(options.minKeywords));
  form.append("max_keywords", String(options.maxKeywords));
  form.append("desc_length", String(options.descriptionLength));
  form.append("title_mode", String(options.titleMode));
  form.append("disambiguate", "0");
  form.append("compound_keywords", compoundKeywordsValue(options.compoundKeywords));
  form.append("gps", "0");
  form.append("avoid_brands", options.avoidBrands ? "1" : "0");
  form.append("lowercase", options.lowercase ? "1" : "0");
  form.append("convert_special_chars", options.convertSpecialChars ? "1" : "0");
  if (options.excludeKeywords) form.append("keywords_exclude", options.excludeKeywords);

  checkDispatch();
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    cache: "no-store",
    body: form,
    signal: AbortSignal.timeout(90_000),
  });

  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => undefined);
    cacheBalance(id, { state: "revoked" }, true);
    throw new PhotoKeyworderError(RECONNECT, response.status);
  }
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
    if (/invalid api key/i.test(reported)) {
      cacheBalance(id, { state: "revoked" }, true);
      throw new PhotoKeyworderError(RECONNECT, 401, payload?.error_code);
    }
    const noCredits =
      response.status === 402 || payload?.credits_left === 0 || /credit/i.test(reported);
    const message = noCredits
      ? PHOTOKEYWORDER_CREDIT_MESSAGE
      : reported || `Keywording ha risposto ${response.status}`;
    if (noCredits) cacheBalance(id, { state: "available", credits: 0 });
    throw new PhotoKeyworderError(redactSecrets(message.replaceAll(token, "[redacted]")), response.status, payload?.error_code);
  }

  const title = payload.title?.trim() ?? "";
  const description = payload.description?.trim() ?? "";
  const keywords = keywordList(payload.keywords);
  if (!title || keywords.length === 0) {
    throw new PhotoKeyworderError("Risposta senza titolo o parole chiave", 502);
  }
  if (typeof payload.credits_left === "number" && Number.isFinite(payload.credits_left) && payload.credits_left >= 0) {
    cacheBalance(id, { state: "available", credits: payload.credits_left });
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

async function fallbackMetadata(input: KeywordImageRequest, checkDispatch: () => void): Promise<PhotoKeyworderMetadata> {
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
  const options = input.options;
  const descriptionLength = ["one short sentence", "one or two sentences", "a detailed paragraph"][options.descriptionLength];
  const titleStyle = ["a short stock title", "a descriptive title similar to the description", "the same text as the description"][options.titleMode];
  const ascii = (value: string) => options.convertSpecialChars
    ? value.normalize("NFKD").replace(/\p{Mark}/gu, "")
    : value;
  const format = (value: string) => ascii(options.lowercase
    ? value.toLowerCase().replace(/(^|[.!?]\s+)(\p{L})/gu, (_, prefix: string, first: string) => prefix + first.toUpperCase())
    : value);
  checkDispatch();
  const text = await chatTextFailover({
    models: VISION_MODEL_CHAIN,
    temperature: 0.2,
    maxTokens: 900,
    timeoutMs: 45_000,
    system: `Return JSON only. {"title":"title","description":"description","keywords":["keyword"]}
Write agency-ready English stock metadata. ${options.avoidBrands ? "Exclude brand names. " : ""}Omit camera settings.
Use ${titleStyle} and write the description in ${descriptionLength}.
Provide between ${options.minKeywords} and ${options.maxKeywords} keywords.
${options.compoundKeywords ? "Keywords may be short compound phrases." : "Each keyword is one English word, with no spaces."}`,
    user: [
      {
        type: "text",
        text: `Theme hint: ${input.suggestion?.trim() || "none"}.${options.excludeKeywords ? " Exclude these keywords: " + options.excludeKeywords : ""}`,
      },
      {
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}`, detail: "high" },
      },
    ],
  });
  const parsed = extractJson(text) as { title?: unknown; description?: unknown; keywords?: unknown };
  const generatedTitle = typeof parsed.title === "string" ? parsed.title.trim() : "";
  const description = format(typeof parsed.description === "string" && parsed.description.trim() ? parsed.description.trim() : generatedTitle);
  const title = options.titleMode === 2 ? description : format(generatedTitle);
  const excluded = new Set(options.excludeKeywords.split(",").map(word => ascii(word.trim()).toLowerCase()));
  const keywords = shapeKeywords(keywordList(parsed.keywords).map(ascii), options.compoundKeywords, Infinity)
    .filter(word => !excluded.has(word.toLowerCase())).slice(0, options.maxKeywords);
  if (!title || keywords.length < Math.min(8, options.minKeywords)) {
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

type Balance = { state: "available"; credits: number } | { state: "revoked" } | { state: "unavailable"; verifiedKey?: boolean };
const BALANCE_TTL = 30_000;
type BalanceEntry = { value: Balance; checkedAt: number; lastKnown: { credits: number; checkedAt: number } | null; imageAccessDenied: boolean };
const shared = globalThis as typeof globalThis & {
  __genesisPkBalances?: Map<string, BalanceEntry>;
  __genesisPkBalanceChecks?: Map<string, Promise<Balance>>;
};
const balances = shared.__genesisPkBalances ??= new Map();
const balanceChecks = shared.__genesisPkBalanceChecks ??= new Map();

function cacheBalance(id: string, value: Balance, denied = false): void {
  const previous = balances.get(id);
  // An older request may still succeed after the image endpoint refused this connection.
  if (previous?.imageAccessDenied) return;
  const checkedAt = Date.now();
  balances.set(id, { value, checkedAt, imageAccessDenied: denied, lastKnown: value.state === "available"
    ? { credits: value.credits, checkedAt } : previous?.lastKnown ?? null });
}

async function fetchBalance({ key, mode }: PhotoKeyworderCredential): Promise<Balance> {
  try {
    const response = await fetch(CREDITS_ENDPOINT, {
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) {
      if (mode === "paired") return { state: "revoked" };
      // Older API keys may have image access without permission to read account credits.
      const rejection = await probePhotoKeyworderToken(key);
      return rejection === PHOTOKEYWORDER_INVALID_KEY ? { state: "revoked" } : { state: "unavailable", verifiedKey: rejection === null };
    }
    if (!response.ok) return { state: "unavailable" };
    const result = await response.json() as { success?: boolean; credits_left?: unknown };
    const value = result.credits_left;
    const credits = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
    if (result.success === true && Number.isFinite(credits) && credits >= 0) {
      return { state: "available", credits };
    }
  } catch {
    // The credential remains available when the balance endpoint is down.
  }
  return { state: "unavailable" };
}

function readBalance(session: PhotoKeyworderCredential, force = false): Promise<Balance> {
  const id = keywordConnectionId(session);
  const previous = balances.get(id);
  if (previous && (previous.imageAccessDenied || (!force && Date.now() - previous.checkedAt < BALANCE_TTL))) {
    return Promise.resolve(previous.value);
  }
  const pending = balanceChecks.get(id);
  if (pending) return pending;
  const promise = fetchBalance(session).then((value) => {
    if (balances.get(id) === previous) cacheBalance(id, value);
    return balances.get(id)?.value ?? value;
  }).finally(() => balanceChecks.delete(id));
  balanceChecks.set(id, promise);
  return promise;
}

export async function photoKeyworderAccount(refresh: "cached" | "refresh" | "force" = "cached") {
  const session = await readPhotoKeyworderSession();
  if (session.state !== "connected") {
    return { state: session.state, mode: null, userId: null, email: null, credits: null, balance: null, lastKnown: null };
  }
  const id = keywordConnectionId(session);
  const balance = refresh === "cached" ? balances.get(id)?.value : await readBalance(session, refresh === "force");
  return {
    state: balance?.state === "revoked" ? "revoked" : "connected",
    mode: session.mode,
    userId: session.userId,
    email: session.email,
    credits: balance?.state === "available" ? balance.credits : null,
    balance: balance?.state ?? null,
    lastKnown: balances.get(id)?.lastKnown ?? null,
  };
}
