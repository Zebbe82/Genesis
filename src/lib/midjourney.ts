import { MIDJOURNEY_MODEL_ID, attemptBudget } from "./models";
import type { GenerationActivity } from "./types";

/** One Midjourney imagine job. The website returns this many separate files. */
export const MJ_IMAGES_PER_JOB = 4;

export const MJ_JOB_CHOICES = [1, 2, 3, 4, 5] as const;
export const MJ_DEFAULT_JOBS = 5;

export const MJ_MAX_KEEP_CHOICES = [1, 2, 3, 4] as const;
export const MJ_DEFAULT_MAX_KEEP = 2;

/** Budget potential keeps, then convert them to complete four-image MJ jobs. */
export function midjourneyAttemptBudget(targetCount: number, maxKeep: number): number {
  const target = Math.max(0, Math.floor(targetCount));
  if (target === 0) return 0;
  return Math.ceil(attemptBudget(target) / clampMaxKeep(maxKeep)) * MJ_IMAGES_PER_JOB;
}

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
  "Midjourney is not connected. Sign in on this computer.";

export const MJ_SESSION_EXPIRED =
  "Midjourney session expired. Sign in again to continue.";

export const MJ_VERIFICATION_REQUIRED = "Complete the Cloudflare check in Genesis to continue.";
export const MJ_VERIFICATION_PENDING = "Midjourney is checking the connection.";

export function midjourneySignInRequired(message: string | null | undefined): boolean {
  return Boolean(message?.startsWith("Midjourney session expired.") || message?.startsWith("Midjourney is not connected."));
}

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

/** V8 uses native --hd resolution; --q 2 is a quality setting for V6/V7. */
function midjourneyHdFlag(version: string): string {
  const major = Number(version.split(".")[0]);
  if (Number.isFinite(major) && major > 0 && (major < 6 || major >= 8)) return "--hd";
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

/** Once MJ accepted a job, failures must never cause another paid submission. */
export class MidjourneyJobError extends Error {
  constructor(public readonly jobId: string, public readonly phase: "status" | "download" | "storage", detail: string) {
    super(`Midjourney job ${jobId}: ${phase} failed. ${detail}`);
    this.name = "MidjourneyJobError";
  }
}

export function isMidjourneyJobError(error: unknown): boolean {
  return error instanceof Error && error.name === "MidjourneyJobError";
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
  | { kind: "images"; images: SeriesImage[]; error?: string }
  | { kind: "stop"; error?: string }
  | { kind: "again" };

/**
 * Launches Midjourney jobs until the kept target is met.
 * `jobCap` is how many jobs are in flight, not how many images are kept.
 * A series that keeps nothing does not count toward the target.
 * Each job reserves its possible keeps until generation AND judging finish.
 * Replacements launch only when settled rejections leave a real shortfall.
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
  const needsAnother = () => kept + inFlight * maxKeep < target;

  const launch = () => {
    while (!halt && !exhausted && !input.stopped?.() && needsAnother() && inFlight < cap && roomForAnother()) {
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
          if (series.error) {
            halt = true;
            error = series.error;
          }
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
  if (!error && kept < target && !input.stopped?.()) {
    error = attempts + MJ_IMAGES_PER_JOB > safetyCap
      ? `Generation safety limit reached: ${kept}/${target} kept after ${attempts}/${safetyCap} generated images.`
      : exhausted
        ? `No unused prompts remain: ${kept}/${target} images kept.`
        : `Generation stopped before the target was reached: ${kept}/${target} images kept.`;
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
  diagnostics?: unknown;
  runtime?: unknown;
  verificationRequired?: boolean;
  verificationPending?: boolean;
  signingIn?: boolean;
  needsSignIn?: boolean;
};

const SUBMIT_CALL_MS = 120_000;
const STATUS_CALL_MS = 30_000;
const FILES_CALL_MS = 90_000;
const FILES_TOTAL_MS = 180_000;
const STATUS_POLL_MS = 2500;
/** A job the site never lists is treated as lost after this long. */
const MISSING_JOB_MS = 3 * 60 * 1000;

type MidjourneyRuntime = Partial<Record<"version" | "electron" | "chrome" | "platform" | "arch", string>> & { gate: boolean };
let connectionCache: (MidjourneyLink & { at: number; runtime?: MidjourneyRuntime }) | null = null;

export function midjourneyRuntimeInfo(): MidjourneyRuntime | null {
  return connectionCache?.runtime ?? null;
}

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
  if (!response.ok) return { error: "bridge", detail: `Desktop bridge ${path}: HTTP ${response.status}` };
  if (!payload || typeof payload !== "object") return { error: "bridge", detail: `Desktop bridge ${path}: invalid JSON response` };
  return payload;
}

export type MidjourneyLink = {
  connected: boolean;
  ready: boolean;
  verificationRequired?: boolean;
  verificationPending?: boolean;
  signingIn?: boolean;
  needsSignIn?: boolean;
};

export async function refreshMidjourneyLink(maxAgeMs = 10_000, signal?: AbortSignal): Promise<MidjourneyLink> {
  signal?.throwIfAborted();
  if (!midjourneyBridgeConfigured()) {
    connectionCache = { at: Date.now(), connected: false, ready: false };
    return { connected: false, ready: false };
  }
  if (connectionCache && !connectionCache.signingIn && !connectionCache.verificationPending &&
      !connectionCache.verificationRequired && Date.now() - connectionCache.at < maxAgeMs) {
    return connectionCache;
  }
  try {
    const payload = await bridgeFetch("/session", { signal });
    signal?.throwIfAborted();
    const connected = payload.connected === true;
    const ready = payload.ready === true || connected;
    const runtime: MidjourneyRuntime = { gate: false };
    if (payload.runtime && typeof payload.runtime === "object") {
      const details = payload.runtime as Record<string, unknown>;
      for (const key of ["version", "electron", "chrome", "platform", "arch"] as const) {
        if (typeof details[key] === "string") runtime[key] = details[key].slice(0, 80);
      }
      runtime.gate = details.gate === true;
    }
    const link = { connected, ready, verificationRequired: payload.verificationRequired === true,
      verificationPending: payload.verificationPending === true, signingIn: payload.signingIn === true,
      needsSignIn: payload.needsSignIn === true };
    connectionCache = { at: Date.now(), runtime, ...link };
    return link;
  } catch {
    signal?.throwIfAborted();
    connectionCache = { at: Date.now(), connected: false, ready: false };
    return { connected: false, ready: false };
  }
}

export async function refreshMidjourneyConnection(maxAgeMs = 10_000, signal?: AbortSignal): Promise<boolean> {
  return (await refreshMidjourneyLink(maxAgeMs, signal)).ready;
}

export function markMidjourneyDisconnected(): void {
  connectionCache = { at: Date.now(), connected: false, ready: false };
}

/** Asks the desktop session window for four image files. Never invents a success. */
export async function requestMidjourneyImages(input: {
  prompt: string;
  mode: "fast" | "relaxed";
  acceptedJobId?: string;
  signal?: AbortSignal;
  onSubmitted?: (jobId: string) => void;
  onDiagnostic?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
  onProgress?: (activity: GenerationActivity) => void;
}): Promise<Buffer[]> {
  const link = await refreshMidjourneyLink(0, input.signal);
  if (link.verificationRequired) throw new MidjourneySessionError(MJ_VERIFICATION_REQUIRED);
  if (!midjourneyBridgeConfigured() || (!link.ready && !link.verificationPending)) {
    markMidjourneyDisconnected();
    throw new MidjourneySessionError(MJ_NOT_CONNECTED);
  }
  const timeoutMs = input.mode === "relaxed" ? 45 * 60 * 1000 : 15 * 60 * 1000;
  let jobId = input.acceptedJobId;
  if (jobId) {
    input.onDiagnostic?.("INFO", `MJ resuming accepted job ${jobId}.`);
  } else {
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // Keep the accepted job ID even if Stop is clicked while the submission is in flight.
    const job = await bridgeFetch("/submit", {
      method: "POST",
      body: { prompt: input.prompt, mode: input.mode },
      timeoutMs: SUBMIT_CALL_MS,
    });
    if (job.error === "session") {
      markMidjourneyDisconnected();
      throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
    }
    if (job.error === "verification") throw new MidjourneySessionError(MJ_VERIFICATION_REQUIRED);
    if (job.error || !job.jobId) {
      throw new Error(job.detail ? `Midjourney job failed (${job.detail}).` : "Midjourney did not accept the job.");
    }
    jobId = job.jobId;
    input.onSubmitted?.(jobId);
    input.onDiagnostic?.("INFO", `MJ submitted job ${jobId}; waiting for completion.`);
  }
  input.onProgress?.("waiting");
  let phase: "status" | "download" = "status";
  try {
    const started = Date.now();
    let lastSeen = started;
    let statusFailures = 0;
    for (;;) {
      if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let status: BridgePayload;
      try {
        status = await bridgeFetch("/status", { method: "POST", body: { jobId }, signal: input.signal });
      } catch (error) {
        if (input.signal?.aborted) throw error;
        status = { error: "network", detail: error instanceof Error ? error.message : "request failed" };
      }
      if (status.error === "session") {
        markMidjourneyDisconnected();
        throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
      }
      if (status.error === "verification") throw new MidjourneySessionError(MJ_VERIFICATION_REQUIRED);
      if (status.error || !status.state) {
        statusFailures += 1;
        const detail = status.detail || status.error || "missing job state";
        input.onDiagnostic?.("WARN", `MJ ${jobId} status attempt ${statusFailures}: ${detail}`);
        if (statusFailures >= 3) throw new MidjourneyJobError(jobId, "status", detail);
      } else {
        statusFailures = 0;
        if (status.state === "done") break;
        if (status.state === "failed") throw new MidjourneyJobError(jobId, "status", status.status || "job failed");
        if (status.state !== "missing") lastSeen = Date.now();
      }
      if (Date.now() - lastSeen > MISSING_JOB_MS) throw new MidjourneyJobError(jobId, "status", "Job is missing from Midjourney.");
      if (Date.now() - started > timeoutMs) throw new MidjourneyJobError(jobId, "status", "Job completion timed out.");
      await waitForMidjourney(STATUS_POLL_MS, input.signal);
    }
    phase = "download";
    input.onDiagnostic?.("INFO", `MJ ${jobId} completed; downloading four image files.`);
    input.onProgress?.("downloading");
    const budget = AbortSignal.timeout(FILES_TOTAL_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, budget]) : budget;
    let lastFailure = "Four image files were not returned.";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (budget.aborted) break;
      try {
        const files = await bridgeFetch("/files", { method: "POST", body: { jobId }, signal, timeoutMs: FILES_CALL_MS });
        if (files.error === "session") {
          markMidjourneyDisconnected();
          throw new MidjourneySessionError(MJ_SESSION_EXPIRED);
        }
        if (Array.isArray(files.diagnostics)) {
          for (const line of files.diagnostics.slice(0, 64)) {
            if (typeof line === "string") input.onDiagnostic?.(files.error ? "WARN" : "INFO", `MJ ${jobId}: ${line}`);
          }
        }
        if (files.error === "verification") throw new MidjourneySessionError(MJ_VERIFICATION_REQUIRED);
        if (!files.error && Array.isArray(files.images) && files.images.length === MJ_IMAGES_PER_JOB) {
          const buffers: (Buffer | null)[] = files.images.map((item) => {
            if (typeof item !== "string" || item.length < 32 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item)) return null;
            const buffer = Buffer.from(item, "base64");
            return buffer.length > 32 ? buffer : null;
          });
          if (buffers.every((item): item is Buffer => item !== null)) {
            input.onDiagnostic?.("INFO", `MJ ${jobId}: received four images (${buffers.reduce((sum, buffer) => sum + buffer.length, 0)} bytes).`);
            input.onProgress?.("saving");
            return buffers;
          }
          lastFailure = "The bridge returned invalid image bytes.";
        } else {
          lastFailure = files.detail || files.error || "The bridge did not return four image files.";
        }
      } catch (error) {
        if (input.signal?.aborted || isMidjourneySessionError(error)) throw error;
        lastFailure = budget.aborted ? "Image download timed out." : error instanceof Error ? error.message : "download failed";
      }
      input.onDiagnostic?.("WARN", `MJ ${jobId} download attempt ${attempt + 1}: ${lastFailure}. Retrying this same job only.`);
      if (attempt < 2 && !budget.aborted) await waitForMidjourney(attempt === 0 ? 1000 : 2500, signal).catch(() => undefined);
    }
    throw new MidjourneyJobError(jobId, "download", lastFailure);
  } catch (error) {
    if (input.signal?.aborted) throw error;
    input.onProgress?.("unavailable");
    if (isMidjourneySessionError(error)) throw error;
    const failure = isMidjourneyJobError(error) ? error : new MidjourneyJobError(jobId, phase, error instanceof Error ? error.message : "request failed");
    input.onDiagnostic?.("ERROR", failure instanceof Error ? failure.message : "Midjourney transfer failed");
    throw failure;
  }
}

function waitForMidjourney(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, milliseconds);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
