import { MIDJOURNEY_MODEL_ID } from "./models";

/** One Midjourney imagine job. The website returns this many separate files. */
export const MJ_IMAGES_PER_JOB = 4;

export const MJ_JOB_CHOICES = [1, 2, 3, 4, 5] as const;
export const MJ_DEFAULT_JOBS = 5;

export const MJ_MAX_KEEP_CHOICES = [1, 2, 3, 4] as const;
export const MJ_DEFAULT_MAX_KEEP = 2;

/** Current default. The form can change it for a batch. */
export const MJ_DEFAULT_VERSION = "8.2";

/** Stock wants the literal prompt, so stylize stays on the low preset. */
export const MJ_STYLIZE = {
  low: 50,
  medium: 100,
  high: 250,
} as const;

export type MidjourneyStylize = keyof typeof MJ_STYLIZE;

export const MJ_DEFAULT_WEIRD = 0;
export const MJ_WEIRD_MAX = 3000;

/**
 * Website variety is chaos, 0–100. 0 makes the four files near-copies.
 * The stock default is one step of 5 above that minimum.
 */
export const MJ_VARIETY_STEP = 5;
export const MJ_VARIETY_MAX = 100;
export const MJ_DEFAULT_VARIETY = MJ_VARIETY_STEP;

export type MidjourneySpeed = "fast" | "relax";

export type MidjourneySettings = {
  version: string;
  stylize: MidjourneyStylize;
  weird: number;
  variety: number;
  raw: boolean;
  hd: boolean;
  speed: MidjourneySpeed;
  maxKeep: number;
};

export const DEFAULT_MIDJOURNEY_SETTINGS: MidjourneySettings = {
  version: MJ_DEFAULT_VERSION,
  stylize: "low",
  weird: MJ_DEFAULT_WEIRD,
  variety: MJ_DEFAULT_VARIETY,
  raw: true,
  hd: false,
  speed: "fast",
  maxKeep: MJ_DEFAULT_MAX_KEEP,
};

export const MJ_NOT_CONNECTED =
  "Midjourney is not connected. Use Accedi a Midjourney and sign in on this computer.";

export const MJ_SESSION_EXPIRED =
  "Midjourney session expired. The batch stopped. Sign in again with Accedi a Midjourney.";

export const SERIES_RANK_REASON = "A higher-scoring image in this series was kept.";

export const SERIES_TARGET_REASON = "The batch already reached its keep target.";

export function isMidjourneyModel(modelId: string | null | undefined): boolean {
  return modelId === MIDJOURNEY_MODEL_ID;
}

export function clampMidjourneyJobs(value: number | null | undefined): (typeof MJ_JOB_CHOICES)[number] {
  const parsed = Math.round(Number(value));
  if (parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4 || parsed === 5) return parsed;
  return MJ_DEFAULT_JOBS;
}

export function clampMaxKeep(value: number | null | undefined): (typeof MJ_MAX_KEEP_CHOICES)[number] {
  const parsed = Math.round(Number(value));
  if (parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4) return parsed;
  return MJ_DEFAULT_MAX_KEEP;
}

export function normalizeMidjourneyVersion(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (/^\d{1,2}(\.\d{1,2})?$/.test(text)) return text;
  return MJ_DEFAULT_VERSION;
}

export function normalizeMidjourneySettings(value: unknown): MidjourneySettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const stylize: MidjourneyStylize =
    record.stylize === "medium" || record.stylize === "high" || record.stylize === "low" ? record.stylize : "low";
  const weirdNumber = Math.round(Number(record.weird));
  const weird = Number.isFinite(weirdNumber) ? Math.max(0, Math.min(MJ_WEIRD_MAX, weirdNumber)) : MJ_DEFAULT_WEIRD;
  const varietyNumber = Math.round(Number(record.variety));
  const variety = Number.isFinite(varietyNumber)
    ? Math.max(0, Math.min(MJ_VARIETY_MAX, varietyNumber))
    : MJ_DEFAULT_VARIETY;
  return {
    version: normalizeMidjourneyVersion(record.version),
    stylize,
    weird,
    variety,
    raw: record.raw !== false,
    hd: record.hd === true,
    speed: record.speed === "relax" ? "relax" : "fast",
    maxKeep: clampMaxKeep(typeof record.maxKeep === "number" ? record.maxKeep : Number(record.maxKeep)),
  };
}

export function readMidjourneySettings(raw: string | null | undefined): MidjourneySettings {
  if (!raw) return { ...DEFAULT_MIDJOURNEY_SETTINGS };
  try {
    return normalizeMidjourneySettings(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_MIDJOURNEY_SETTINGS };
  }
}

/** Older Midjourney builds used --hd. Current ones spend Fast hours through --q 2. */
function midjourneyHdFlag(version: string): string {
  const major = Number(version.split(".")[0]);
  if (Number.isFinite(major) && major > 0 && major < 6) return "--hd";
  return "--q 2";
}

/**
 * Parameters follow the planner prompt. They do not rewrite the scene.
 * Flags use the spelling the website itself stores in full_command
 * (--raw, --stylize, --weird, --chaos), because jobs go straight to its submit endpoint.
 */
export function accompanyMidjourneyPrompt(prompt: string, settings: MidjourneySettings, aspectRatio: string): string {
  const body = prompt.trim();
  const major = Number(settings.version.split(".")[0]);
  const parts = [`--ar ${aspectRatio.trim()}`, `--v ${settings.version}`];
  if (settings.raw) parts.push(Number.isFinite(major) && major >= 8 ? "--raw" : "--style raw");
  parts.push(`--stylize ${MJ_STYLIZE[settings.stylize]}`);
  if (settings.weird > 0) parts.push(`--weird ${settings.weird}`);
  if (settings.variety > 0) parts.push(`--chaos ${settings.variety}`);
  parts.push(settings.speed === "relax" ? "--relax" : "--fast");
  if (settings.hd) parts.push(midjourneyHdFlag(settings.version));
  return `${body} ${parts.join(" ")}`.trim();
}

export function midjourneySubmitMode(speed: MidjourneySpeed): "fast" | "relaxed" {
  return speed === "relax" ? "relaxed" : "fast";
}

export class MidjourneySessionError extends Error {
  constructor(message = MJ_SESSION_EXPIRED) {
    super(message);
    this.name = "MidjourneySessionError";
  }
}

export function isMidjourneySessionError(error: unknown): boolean {
  return error instanceof MidjourneySessionError || (error instanceof Error && error.name === "MidjourneySessionError");
}

export type SeriesImage = {
  id: string;
  defect: boolean;
  score: number;
  /** Other ids in this series that look like the same picture. */
  similarTo?: readonly string[];
};

export const SERIES_SIMILAR_REASON = "A better image from the same similar pair was kept.";

function clusterRoots(images: readonly SeriesImage[]): Map<string, string> {
  const parent = new Map(images.map((image) => [image.id, image.id]));
  const find = (id: string): string => {
    const current = parent.get(id) ?? id;
    if (current === id) return id;
    const root = find(current);
    parent.set(id, root);
    return root;
  };
  const join = (left: string, right: string) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(a, b);
  };
  const ids = new Set(images.map((image) => image.id));
  for (const image of images) {
    for (const peer of image.similarTo ?? []) {
      if (ids.has(peer)) join(image.id, peer);
    }
  }
  return new Map(images.map((image) => [image.id, find(image.id)]));
}

/**
 * Defects are discarded first. `cap` is min(maxKeep, remaining).
 * When the clean set already fits in the cap, every clean image is kept, even if some look alike.
 * When there are more clean images than the cap, one image is taken from each similarity cluster,
 * highest score first, and any slots still open are filled by score.
 */
export function selectSeriesKeeps(images: readonly SeriesImage[], maxKeep: number, remaining: number): string[] {
  const cap = Math.min(Math.max(0, Math.floor(maxKeep)), Math.max(0, Math.floor(remaining)));
  if (cap < 1) return [];
  const clean = images
    .map((image, index) => ({ image, index }))
    .filter((item) => item.image.defect !== true);
  clean.sort((left, right) => right.image.score - left.image.score || left.index - right.index);
  if (clean.length <= cap) return clean.map((item) => item.image.id);
  const roots = clusterRoots(clean.map((item) => item.image));
  const chosen: typeof clean = [];
  const picked = new Set<string>();
  const used = new Set<string>();
  for (const item of clean) {
    if (chosen.length >= cap) break;
    const root = roots.get(item.image.id) ?? item.image.id;
    if (used.has(root)) continue;
    chosen.push(item);
    picked.add(item.image.id);
    used.add(root);
  }
  for (const item of clean) {
    if (chosen.length >= cap) break;
    if (picked.has(item.image.id)) continue;
    chosen.push(item);
    picked.add(item.image.id);
  }
  return chosen.map((item) => item.image.id);
}

export type SeriesYield =
  | { kind: "images"; images: SeriesImage[] }
  | { kind: "stop"; error?: string }
  | { kind: "again" };

/**
 * Launches Midjourney jobs until the kept target is met.
 * `jobCap` is how many jobs are in flight, not how many images are kept.
 * A series that keeps nothing does not count toward the target.
 * Nothing is queued past the cap: a new job starts only when one finishes.
 */
export async function driveMidjourneyJobs(input: {
  targetCount: number;
  safetyCap: number;
  jobCap: number;
  maxKeep: number;
  initialKept?: number;
  initialAttempts?: number;
  stopped?: () => boolean;
  nextSeries: () => Promise<SeriesYield | null>;
  onSettled?: (images: SeriesImage[], chosenIds: string[]) => void;
}): Promise<{ keptIds: string[]; peakInFlight: number; jobsStarted: number; error: string | null }> {
  let kept = Math.max(0, Math.floor(input.initialKept ?? 0));
  let attempts = Math.max(0, Math.floor(input.initialAttempts ?? 0));
  let inFlight = 0;
  let peakInFlight = 0;
  let jobsStarted = 0;
  let halt = false;
  let exhausted = false;
  let error: string | null = null;
  const keptIds: string[] = [];
  const pending = new Set<Promise<void>>();
  const cap = clampMidjourneyJobs(input.jobCap);
  const maxKeep = clampMaxKeep(input.maxKeep);
  const target = Math.max(0, Math.floor(input.targetCount));
  const safetyCap = Math.max(0, Math.floor(input.safetyCap));

  const roomForAnother = () => safetyCap - attempts - inFlight * MJ_IMAGES_PER_JOB >= MJ_IMAGES_PER_JOB;

  const launch = () => {
    while (!halt && !exhausted && !input.stopped?.() && kept < target && inFlight < cap && roomForAnother()) {
      inFlight += 1;
      jobsStarted += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      const task = (async () => {
        try {
          const series = await input.nextSeries();
          if (series == null) {
            exhausted = true;
            return;
          }
          if (series.kind === "stop") {
            halt = true;
            error = series.error ?? error;
            return;
          }
          if (series.kind === "again") return;
          const images = series.images.slice(0, MJ_IMAGES_PER_JOB);
          const chosen = selectSeriesKeeps(images, maxKeep, target - kept);
          kept += chosen.length;
          attempts += images.length;
          keptIds.push(...chosen);
          input.onSettled?.(images, chosen);
        } catch (caught) {
          if (isMidjourneySessionError(caught)) {
            halt = true;
            error = caught instanceof Error ? caught.message : MJ_SESSION_EXPIRED;
            return;
          }
          throw caught;
        } finally {
          inFlight -= 1;
        }
      })();
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
  };

  launch();
  while (pending.size > 0) {
    await Promise.race(pending);
    if (!halt && !exhausted && !input.stopped?.()) launch();
  }
  return { keptIds, peakInFlight, jobsStarted, error };
}

type BridgePayload = {
  error?: string;
  detail?: string;
  jobId?: string;
  state?: "done" | "failed" | "running" | "missing";
  status?: string;
  images?: unknown;
  connected?: boolean;
  ready?: boolean;
};

const SUBMIT_CALL_MS = 120_000;
const STATUS_CALL_MS = 30_000;
const FILES_CALL_MS = 180_000;
const STATUS_POLL_MS = 2500;
/** A job the site never lists is treated as lost after this long. */
const MISSING_JOB_MS = 3 * 60 * 1000;

let connectionCache: { at: number; connected: boolean; ready: boolean } | null = null;

export function midjourneyBridgeConfigured(): boolean {
  return Boolean(process.env.LOTTO_MJ_BRIDGE?.trim() && process.env.LOTTO_MJ_BRIDGE_TOKEN?.trim());
}

export function midjourneyCachedConnected(): boolean {
  return connectionCache?.connected === true;
}

/** Cookies in the Midjourney profile are enough to try a batch, even before a named session cookie is recognized. */
export function midjourneyCachedReady(): boolean {
  return connectionCache?.ready === true;
}

function bridgeUrl(path: string): string | null {
  const base = process.env.LOTTO_MJ_BRIDGE?.trim().replace(/\/$/, "");
  if (!base || !process.env.LOTTO_MJ_BRIDGE_TOKEN?.trim()) return null;
  return `${base}${path}`;
}

async function bridgeFetch(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number },
): Promise<BridgePayload> {
  const url = bridgeUrl(path);
  if (!url) return { error: "offline" };
  const limit = AbortSignal.timeout(init?.timeoutMs ?? STATUS_CALL_MS);
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      "content-type": "application/json",
      "x-genesis-mj": process.env.LOTTO_MJ_BRIDGE_TOKEN ?? "",
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit,
    cache: "no-store",
  });
  const payload = (await response.json().catch(() => null)) as BridgePayload | null;
  if (!payload || typeof payload !== "object") return { error: "offline" };
  return payload;
}

export type MidjourneyLink = { connected: boolean; ready: boolean };

export async function refreshMidjourneyLink(maxAgeMs = 10_000): Promise<MidjourneyLink> {
  if (!midjourneyBridgeConfigured()) {
    connectionCache = { at: Date.now(), connected: false, ready: false };
    return { connected: false, ready: false };
  }
  if (connectionCache && Date.now() - connectionCache.at < maxAgeMs) {
    return { connected: connectionCache.connected, ready: connectionCache.ready };
  }
  try {
    const payload = await bridgeFetch("/session");
    const connected = payload.connected === true;
    const ready = payload.ready === true || connected;
    connectionCache = { at: Date.now(), connected, ready };
    return { connected, ready };
  } catch {
    connectionCache = { at: Date.now(), connected: false, ready: false };
    return { connected: false, ready: false };
  }
}

export async function refreshMidjourneyConnection(maxAgeMs = 10_000): Promise<boolean> {
  return (await refreshMidjourneyLink(maxAgeMs)).ready;
}

export function markMidjourneyDisconnected(): void {
  connectionCache = { at: Date.now(), connected: false, ready: false };
}

/** Asks the desktop session window for four image files. Never invents a success. */
export async function requestMidjourneyImages(input: {
  prompt: string;
  mode: "fast" | "relaxed";
  signal?: AbortSignal;
  onSubmitted?: (jobId: string) => void;
}): Promise<Buffer[]> {
  const link = await refreshMidjourneyLink(0);
  if (!midjourneyBridgeConfigured() || !link.ready) {
    markMidjourneyDisconnected();
    throw new MidjourneySessionError(MJ_NOT_CONNECTED);
  }
  const timeoutMs = input.mode === "relaxed" ? 45 * 60 * 1000 : 15 * 60 * 1000;
  const job = await bridgeFetch("/submit", {
    method: "POST",
    body: { prompt: input.prompt, mode: input.mode },
    signal: input.signal,
    timeoutMs: SUBMIT_CALL_MS,
  });
  if (job.error === "session") {
    markMidjourneyDisconnected();
    throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
  }
  if (job.error || !job.jobId) {
    throw new Error(job.detail ? `Midjourney job failed (${job.detail}).` : "Midjourney did not accept the job.");
  }
  const jobId = job.jobId;
  input.onSubmitted?.(jobId);
  const started = Date.now();
  let lastSeen = started;
  for (;;) {
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const status = await bridgeFetch("/status", { method: "POST", body: { jobId }, signal: input.signal });
    if (status.error === "session") {
      markMidjourneyDisconnected();
      throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
    }
    if (status.state === "done") break;
    if (status.state === "failed") {
      throw new Error(`Midjourney job failed (${status.status || "failed"}).`);
    }
    const now = Date.now();
    if (status.state !== "missing") lastSeen = now;
    if (now - lastSeen > MISSING_JOB_MS) throw new Error("Midjourney lost the job.");
    if (now - started > timeoutMs) throw new Error("Midjourney job timed out.");
    await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_MS));
  }
  const files = await bridgeFetch("/files", {
    method: "POST",
    body: { jobId },
    signal: input.signal,
    timeoutMs: FILES_CALL_MS,
  });
  if (files.error === "session") {
    markMidjourneyDisconnected();
    throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
  }
  if (!Array.isArray(files.images) || files.images.length !== MJ_IMAGES_PER_JOB) {
    throw new Error("Midjourney did not return four image files.");
  }
  const buffers = files.images.map((item) => {
    if (typeof item !== "string" || item.length < 32) return null;
    const buffer = Buffer.from(item, "base64");
    return buffer.length > 32 ? buffer : null;
  });
  if (buffers.some((item) => !item)) {
    throw new Error("Midjourney did not return four image files.");
  }
  return buffers as Buffer[];
}
