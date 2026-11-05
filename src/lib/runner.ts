import fs from "node:fs";
import path from "node:path";
import { engineFileRel, engineJpeg, fitToRatio } from "./crop";
import { parseCreative } from "./creative";
import {
  absoluteImagePath,
  clearImageExportPath,
  dataDir,
  getImageRow,
  getJobRow,
  insertImage,
  listImages,
  listRunningJobIds,
  readBrief,
  readPlan,
  rejectPendingImages,
  saveImageAgency,
  saveImageExportPath,
  saveImageKeywords,
  saveImageUpscaleStatus,
  savePlan,
  setImageVerdict,
  setJobUpscaleEnabled,
  settlePendingVerdict,
  toJobView,
  updateJob,
} from "./db";
import {
  MJ_IMAGES_PER_JOB,
  MJ_NOT_CONNECTED,
  MJ_SESSION_EXPIRED,
  SERIES_RANK_REASON,
  SERIES_SIMILAR_REASON,
  SERIES_TARGET_REASON,
  accompanyMidjourneyPrompt,
  clampMidjourneyJobs,
  driveMidjourneyJobs,
  isMidjourneyModel,
  isMidjourneySessionError,
  midjourneySubmitMode,
  readMidjourneySettings,
  refreshMidjourneyConnection,
} from "./midjourney";
import { generationTier, getModel } from "./models";
import { writeStockMetadata } from "./metadata";
import { OPENROUTER_CREDIT_MESSAGE, isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import {
  keywordImage,
  PHOTOKEYWORDER_CREDIT_MESSAGE,
  photoKeyworderConfigured,
  knownPhotoKeyworderCredits,
  rememberPhotoKeyworderCredits,
} from "./photokeyworder";
import { buildPlan, distinctPrompts } from "./planner";
import { SCENE_CHUNK, planThemeScenes, shouldPlanFreshScenes, usesExactPrompt } from "./scene-plan";
import { SIMILAR_THRESHOLD, linkSimilar, visualPrint, visualSimilarity } from "./series-similarity";
import { startBlocker } from "./preflight";
import { providerForModel } from "./providers";
import { reviewImage } from "./qa";
import { redactSecrets } from "./redact";
import { clampLongSide, explicitAspectRatio } from "./ratios";
import { readLocalSettings, agencyExportName, publishAgencyJpeg, writeKeywordCsv } from "./settings";
import {
  NOT_THE_AGENCY_FILE,
  UpscaleError,
  VULKAN_MISSING,
  isGpuMemoryFailure,
  upscaleToAgency,
} from "./upscale";
import { beginUpscale, endUpscale } from "./upscale-progress";
import type { JobRow } from "./db";
import type { PhotoKeyworderMetadata } from "./photokeyworder";
import type { CullDefect, JobView, PlannedPrompt } from "./types";

const globalRun = globalThis as unknown as {
  __lottoRunning?: Set<string>;
  __lottoKeywording?: Set<string>;
};

function runningSet(): Set<string> {
  if (!globalRun.__lottoRunning) globalRun.__lottoRunning = new Set();
  return globalRun.__lottoRunning;
}

function keywordSet(): Set<string> {
  if (!globalRun.__lottoKeywording) globalRun.__lottoKeywording = new Set();
  return globalRun.__lottoKeywording;
}

function clientError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return redactSecrets(message).slice(0, 400);
}

const PK_EMPTY = PHOTOKEYWORDER_CREDIT_MESSAGE;

/** Choices on the form. Anything else stays at 2. */
export const GENERATION_LANE_CHOICES = [1, 2, 4, 8, 10] as const;

/** Two Nomos8k upscales. Never three. Drops to one after a GPU memory failure. */
export const UPSCALE_LANES = 2;

/** A prompt is abandoned after this many culling rejects. */
export const PROMPT_REJECT_LIMIT = 2;

/** PhotoKeyworder requests in flight for one batch. */
export const PK_CONCURRENCY = 10;

/** Parallel Gemini 4 Argon checks. Generation does not wait on these. */
export const QA_CONCURRENCY = 10;

export const USER_STOP_MESSAGE = "Batch stopped by user";

export const JUDGING_REASON = "Judging QA...";

export const STOPPED_QA_REASON = "Stopped before QA completed";

const stopFlags = new Set<string>();
const abortControllers = new Map<string, AbortController>();
const qaAbortControllers = new Map<string, AbortController>();
const jobWake = new Map<string, () => void>();

function wakeJob(jobId: string): void {
  jobWake.get(jobId)?.();
}

export function requestStop(jobId: string): Promise<void> {
  stopFlags.add(jobId);
  abortControllers.get(jobId)?.abort();
  qaAbortControllers.get(jobId)?.abort();
  rejectPendingImages(jobId, STOPPED_QA_REASON);
  const row = getJobRow(jobId);
  if (row?.status === "running") {
    const deliver = !manualCull(row) && row.kept_count > 0;
    updateJob(jobId, {
      status: "stopped",
      error: USER_STOP_MESSAGE,
      pipelineStage: deliver ? "keyword" : manualCull(row) ? "generate" : "done",
    });
  }
  wakeJob(jobId);
  if (runningSet().has(jobId)) return Promise.resolve();
  return finishStoppedJob(jobId);
}

function jobStopped(jobId: string): boolean {
  return stopFlags.has(jobId) || getJobRow(jobId)?.status === "stopped";
}

/** Prompts that already produced a keep. */
export function conceptCursor(keptSlotIndexes: readonly number[]): number {
  return new Set(keptSlotIndexes.filter((index) => Number.isInteger(index))).size;
}

export function clampGenerationLanes(value: number): 1 | 2 | 4 | 8 | 10 {
  if (value === 1 || value === 4 || value === 8 || value === 10) return value;
  return 2;
}

/** Images to launch now. The lane count stays in force down to the last image. */
export function waveSize(concurrency: number, needed: number): number {
  const lanes = clampGenerationLanes(concurrency);
  const remaining = Math.floor(needed);
  if (remaining < 1) return 0;
  return Math.min(lanes, remaining);
}

/** Open generation slots once in-flight work is counted. Never a serial tail. */
export function launchWidth(input: {
  lanes: number;
  keptCount: number;
  inFlightGenerations: number;
  inFlightQa: number;
  targetCount: number;
  attemptCount: number;
  safetyCap: number;
}): number {
  const lanes = clampGenerationLanes(input.lanes);
  const open = Math.floor(input.targetCount - (input.keptCount + input.inFlightGenerations + input.inFlightQa));
  const room = Math.floor(input.safetyCap - (input.attemptCount + input.inFlightGenerations));
  if (open < 1 || room < 1) return 0;
  return Math.min(lanes, open, room);
}

/** Never more than the chosen lanes, the images still needed, or the safety room. */
export function generationWidth(input: {
  lanes: number;
  attemptCount: number;
  safetyCap: number;
  remainingNeeded: number;
}): number {
  if (!Number.isFinite(input.attemptCount) || !Number.isFinite(input.safetyCap)) return 0;
  const room = input.safetyCap - input.attemptCount;
  const needed = Math.floor(input.remainingNeeded);
  if (room < 1 || needed < 1) return 0;
  return Math.min(waveSize(input.lanes, needed), room);
}

export function selectGenerationSlots(input: {
  plan: PlannedPrompt[];
  images: readonly { slotIndex: number; verdict: string }[];
  width: number;
  /** Slot indexes whose JPEG is not in SQLite yet. */
  reserved?: readonly number[];
}): PlannedPrompt[] {
  const width = Math.max(0, Math.floor(input.width));
  if (width < 1) return [];
  const kept = new Set<number>(input.reserved ?? []);
  const rejects = new Map<number, number>();
  for (const image of input.images) {
    if (!Number.isInteger(image.slotIndex)) continue;
    if (image.verdict === "keep" || image.verdict === "pending") kept.add(image.slotIndex);
    else if (image.verdict === "reject") {
      rejects.set(image.slotIndex, (rejects.get(image.slotIndex) ?? 0) + 1);
    }
  }
  const chosen: PlannedPrompt[] = [];
  for (const slot of distinctPrompts(input.plan)) {
    if (kept.has(slot.index)) continue;
    if ((rejects.get(slot.index) ?? 0) >= PROMPT_REJECT_LIMIT) continue;
    chosen.push(slot);
    if (chosen.length === width) break;
  }
  return chosen;
}

export function nextUpscaleLanes(current: number, gpuMemoryFailure: boolean): number {
  const lanes = Math.min(UPSCALE_LANES, Math.max(1, Math.floor(current) || 1));
  if (gpuMemoryFailure && lanes > 1) return 1;
  return lanes;
}

function creditExhausted(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /credit/i.test(message);
}

type Gate = { limit: number; active: number; waiters: Array<() => void> };

function makeGate(limit: number): Gate {
  return { limit, active: 0, waiters: [] };
}

async function acquire(gate: Gate): Promise<void> {
  if (gate.active < gate.limit) {
    gate.active += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    gate.waiters.push(() => {
      gate.active += 1;
      resolve();
    });
  });
}

function release(gate: Gate): void {
  gate.active = Math.max(0, gate.active - 1);
  const next = gate.waiters.shift();
  if (next) next();
}

type Pipeline = {
  keyword: Gate;
  upscale: Gate;
  pending: Set<Promise<void>>;
  delivering: Set<string>;
  upscaled: number;
  upscaleSeen: number;
  exportIndex: number;
  lastError: string;
  creditBlocked: boolean;
};

const pipelines = new Map<string, Pipeline>();

function pipelineFor(jobId: string): Pipeline {
  let pipe = pipelines.get(jobId);
  if (!pipe) {
    pipe = {
      keyword: makeGate(PK_CONCURRENCY),
      upscale: makeGate(UPSCALE_LANES),
      pending: new Set(),
      delivering: new Set(),
      upscaled: 0,
      upscaleSeen: 0,
      exportIndex: 0,
      lastError: "",
      creditBlocked: false,
    };
    pipelines.set(jobId, pipe);
  }
  return pipe;
}

const deliveryTails = new Map<string, Promise<void>>();

function enqueueDelivery(jobId: string, work: () => Promise<void>): Promise<void> {
  const previous = deliveryTails.get(jobId) ?? Promise.resolve();
  const run = previous.then(work, work);
  deliveryTails.set(
    jobId,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function mapPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  const gate = makeGate(Math.max(1, limit));
  await Promise.all(
    items.map(async (item) => {
      await acquire(gate);
      try {
        await worker(item);
      } finally {
        release(gate);
      }
    }),
  );
}

async function keywordOne(jobId: string, imageId: string, pipe: Pipeline): Promise<void> {
  if (pipe.creditBlocked) return;
  const row = getJobRow(jobId);
  const image = listImages(jobId).find((item) => item.id === imageId);
  const stored = getImageRow(imageId);
  if (!row || !image || image.verdict !== "keep" || !stored?.file_rel) return;
  if (image.title && image.keywords && image.keywords.length > 0) return;
  if (knownPhotoKeyworderCredits() != null && (knownPhotoKeyworderCredits() ?? 0) < 1 && !openRouterConfigured()) {
    pipe.creditBlocked = true;
    pipe.lastError = PK_EMPTY;
    updateJob(jobId, { keywordError: PK_EMPTY, keywordCredits: 0 });
    return;
  }
  try {
    const absolute = absoluteImagePath(stored.file_rel);
    const meta = await keywordImage({
      jpeg: fs.readFileSync(absolute),
      filename: path.basename(absolute),
      suggestion: readBrief(row).themeEn,
      compoundKeywords: readLocalSettings().compoundKeywords,
    });
    await writeStockMetadata(absolute, meta);
    saveImageKeywords(imageId, meta);
    if (meta.creditsLeft != null) rememberPhotoKeyworderCredits(meta.creditsLeft);
  } catch (error) {
    if (creditExhausted(error)) {
      pipe.creditBlocked = true;
      pipe.lastError = PK_EMPTY;
      rememberPhotoKeyworderCredits(0);
      updateJob(jobId, { keywordError: PK_EMPTY, keywordCredits: 0 });
      return;
    }
    pipe.lastError = clientError(error, "Keywording failed");
  }
}

function keptInOrder(jobId: string) {
  return listImages(jobId)
    .filter((image) => image.verdict === "keep")
    .sort((left, right) => left.slotIndex - right.slotIndex);
}

function keyworded(image: { title: string | null; keywords: string[] | null }): boolean {
  return Boolean(image.title) && (image.keywords?.length ?? 0) > 0;
}

function writeCsvFromExports(jobId: string, folder: string | null): void {
  if (!folder) return;
  const csvRows: { filename: string; title: string; description: string; keywords: string[] }[] = [];
  for (const image of keptInOrder(jobId)) {
    if (!keyworded(image) || !image.exportPath || !fs.existsSync(image.exportPath)) continue;
    csvRows.push({
      filename: path.basename(image.exportPath),
      title: image.title || "image",
      description: image.description ?? image.title ?? "image",
      keywords: image.keywords ?? [],
    });
  }
  try {
    writeKeywordCsv(folder, csvRows);
  } catch (error) {
    pipelineFor(jobId).lastError = clientError(error, "Could not write the keyword CSV.");
  }
}

function removeExportedFile(imageId: string): void {
  const row = getImageRow(imageId);
  const dest = row?.export_path;
  if (!dest) return;
  try {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  } catch (error) {
    console.error("remove export", error);
  }
  clearImageExportPath(imageId);
}

async function exportKeptFiles(jobId: string, upscaleEnabled: boolean): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;
  const folder = row.output_folder?.trim() || readLocalSettings().outputFolder;
  const keeps = keptInOrder(jobId);
  if (!upscaleEnabled) {
    keeps.forEach((image, index) => {
      if (!keyworded(image)) return;
      if (image.exportPath && fs.existsSync(image.exportPath)) return;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel || !folder) return;
      try {
        const dest = publishAgencyJpeg(
          absoluteImagePath(stored.file_rel),
          agencyExportName({ index, title: image.title || "image" }),
          folder,
        );
        saveImageExportPath(image.id, dest);
        saveImageAgency(image.id, stored.file_rel);
        saveImageUpscaleStatus(image.id, "skipped");
      } catch (error) {
        saveImageUpscaleStatus(image.id, "failed");
        pipelineFor(jobId).lastError = clientError(error, "Export failed");
      }
    });
  } else {
    const tasks: UpscaleTask[] = [];
    keeps.forEach((image, index) => {
      if (!keyworded(image)) return;
      const alreadyUpscaled = image.upscaleStatus === "done" && Boolean(image.exportPath && fs.existsSync(image.exportPath));
      if (alreadyUpscaled) return;
      if (image.exportPath && image.upscaleStatus === "skipped") {
        try {
          if (fs.existsSync(image.exportPath)) fs.unlinkSync(image.exportPath);
        } catch (error) {
          console.error("replace native export", error);
        }
        clearImageExportPath(image.id);
      }
      const stored = getImageRow(image.id);
      if (!stored?.file_rel) return;
      tasks.push({
        imageId: image.id,
        source: absoluteImagePath(stored.file_rel),
        meta: {
          title: image.title || "image",
          description: image.description ?? image.title ?? "image",
          keywords: image.keywords ?? [],
          creditsLeft: null,
          generationId: null,
        },
        agencyRel: path.join("jobs", jobId, `${image.id}-agency.jpg`),
        exportIndex: index,
        serialRetry: false,
      });
    });
    if (tasks.length > 0) {
      const done = keeps.filter((image) => image.upscaleStatus === "done" && image.exportPath).length;
      const result = await upscalePending(jobId, tasks, done);
      if (result.failed > 0) pipelineFor(jobId).lastError = result.lastError;
    }
  }
  writeCsvFromExports(jobId, folder);
}

function manualCull(row: { culling_mode?: string | null }): boolean {
  return row.culling_mode === "manual";
}

/** Step 2 then step 3. Final JPEGs are written only after keywording. Re-entry exports newly kept files. */
async function runDelivery(
  jobId: string,
  keyword?: (jobId: string, imageId: string) => Promise<void>,
): Promise<void> {
  try {
    const row = getJobRow(jobId);
    if (!row) return;
    const keeps = listImages(jobId).filter((image) => image.verdict === "keep");
    const folder = row.output_folder?.trim() || readLocalSettings().outputFolder;
    if (keeps.length === 0) {
      writeCsvFromExports(jobId, folder);
      return;
    }
    const pending = keeps.filter((image) => !keyworded(image));
    if (pending.length > 0 && !keyword && !photoKeyworderConfigured() && !openRouterConfigured()) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "The PhotoKeyworder API key is missing.",
        pipelineStage: "keyword",
      });
    } else if (pending.length > 0) {
      updateJob(jobId, { keywordStatus: "running", keywordError: null, pipelineStage: "keyword" });
      const pipe = pipelineFor(jobId);
      await mapPool(pending, PK_CONCURRENCY, (image) =>
        keyword ? keyword(jobId, image.id) : keywordOne(jobId, image.id, pipe),
      );
      await settleDelivery(jobId);
    } else {
      updateJob(jobId, { keywordStatus: "done", keywordError: null });
    }
    const fresh = getJobRow(jobId);
    updateJob(jobId, { pipelineStage: "export" });
    await exportKeptFiles(jobId, (fresh ?? row).upscale_enabled !== 0);
  } finally {
    endUpscale(jobId);
  }
}

function deliverBatch(jobId: string): Promise<void> {
  return enqueueDelivery(jobId, () => runDelivery(jobId));
}

/** Keyword, 4x when enabled, copy into the destination folder, and rewrite the CSV. */
export function syncKeptExports(
  jobId: string,
  keyword?: (jobId: string, imageId: string) => Promise<void>,
): Promise<void> {
  return enqueueDelivery(jobId, () => runDelivery(jobId, keyword));
}

export async function finishStoppedJob(jobId: string): Promise<void> {
  rejectPendingImages(jobId, STOPPED_QA_REASON);
  const row = getJobRow(jobId);
  if (!row) return;
  const stopped = { status: "stopped" as const, error: USER_STOP_MESSAGE };
  if (!manualCull(row) && row.kept_count > 0) {
    updateJob(jobId, { ...stopped, pipelineStage: "keyword" });
    try {
      await deliverBatch(jobId);
    } finally {
      updateJob(jobId, { ...stopped, pipelineStage: "done" });
    }
    return;
  }
  updateJob(jobId, {
    ...stopped,
    pipelineStage: manualCull(row) ? "generate" : "done",
  });
}

function pastGeneration(row: JobRow): boolean {
  if (row.status === "done" || row.status === "stopped") return true;
  return row.pipeline_stage === "keyword" || row.pipeline_stage === "export" || row.pipeline_stage === "done";
}

/** Keep anyway delivers the new file. Reject anyway removes it and rewrites the CSV. */
export async function applyImageOverride(
  jobId: string,
  imageId: string,
  verdict: "keep" | "reject",
  keyword?: (jobId: string, imageId: string) => Promise<void>,
): Promise<JobView | null> {
  const existing = getJobRow(jobId);
  if (!existing) return null;
  const view = setImageVerdict(imageId, verdict);
  if (!view || view.id !== jobId) return null;
  const row = getJobRow(jobId);
  if (verdict === "reject") {
    await enqueueDelivery(jobId, async () => {
      removeExportedFile(imageId);
      const folder = row?.output_folder?.trim() || readLocalSettings().outputFolder;
      writeCsvFromExports(jobId, folder);
    });
  } else if (row && pastGeneration(row)) {
    await syncKeptExports(jobId, keyword);
  }
  const latest = getJobRow(jobId);
  if (
    latest &&
    latest.status === "done" &&
    latest.kept_count < latest.target_count &&
    latest.attempt_count < latest.safety_cap
  ) {
    const need = Math.max(1, latest.target_count - latest.kept_count);
    const blocked = await startBlocker(latest.model_id, need);
    if (blocked) updateJob(jobId, { error: blocked });
    else {
      updateJob(jobId, { status: "running", error: null, pipelineStage: "generate" });
      kickJob(jobId);
    }
  }
  const fresh = getJobRow(jobId);
  return fresh ? toJobView(fresh) : view;
}

async function settleDelivery(jobId: string): Promise<void> {
  const pipe = pipelines.get(jobId);
  const images = listImages(jobId).filter((image) => image.verdict === "keep");
  if (images.length === 0) return;
  const keyworded = images.filter((image) => image.title && (image.keywords?.length ?? 0) > 0).length;
  if (keyworded === images.length) {
    updateJob(jobId, { keywordStatus: "done", keywordError: null });
    return;
  }
  updateJob(jobId, {
    keywordStatus: keyworded > 0 ? "partial" : "failed",
    keywordError: pipe?.creditBlocked ? PK_EMPTY : pipe?.lastError || "Keywording is incomplete.",
    keywordCredits: pipe?.creditBlocked ? 0 : undefined,
  });
}

async function extendPlan(row: JobRow): Promise<boolean> {
  const plan = readPlan(row);
  if (plan.length >= row.safety_cap) return false;
  const variety = plan.find((slot) => typeof slot.variety === "number")?.variety ?? 0;
  const count = Math.min(SCENE_CHUNK, row.safety_cap - plan.length);
  if (count < 1) return false;
  const brief = readBrief(row);
  const creative = parseCreative({
    visualStyle: row.visual_style,
    lighting: row.lighting,
    framing: row.framing,
    people: row.people,
    copySpace: row.copy_space,
  });
  let scenes: string[] = [];
  try {
    scenes = await planThemeScenes({
      brief,
      count,
      variety,
      creative,
      avoid: plan.map((slot) => slot.prompt.split(/Camera:|Composition:/i)[0]?.trim().slice(0, 220) ?? slot.prompt.slice(0, 220)),
    });
  } catch (error) {
    if (isOpenRouterCreditError(error)) throw error;
  }
  const extra = buildPlan({
    brief,
    modelId: row.model_id,
    safetyCap: count,
    scenes,
    variety,
    creative,
    startIndex: plan.length,
  });
  if (extra.length < 1) return false;
  savePlan(row.id, [...plan, ...extra]);
  return true;
}

async function finishAfterGeneration(jobId: string, status: "done" | "stopped"): Promise<void> {
  const row = getJobRow(jobId);
  const stopped = status === "stopped" || jobStopped(jobId);
  if (row && manualCull(row)) {
    updateJob(jobId, {
      status: stopped ? "stopped" : "done",
      error: stopped ? USER_STOP_MESSAGE : null,
      pipelineStage: "generate",
    });
    return;
  }
  await deliverBatch(jobId);
  if (stopped) {
    updateJob(jobId, { status: "stopped", error: USER_STOP_MESSAGE, pipelineStage: "done" });
    return;
  }
  updateJob(jobId, { status: "done", error: null, pipelineStage: "done" });
}

export function kickJob(jobId: string): void {
  const running = runningSet();
  if (running.has(jobId)) return;
  running.add(jobId);
  void runJob(jobId).finally(() => running.delete(jobId));
}

export function resumeInterruptedJobs(): void {
  try {
    for (const id of listRunningJobIds()) {
      const row = getJobRow(id);
      if (!row) continue;
      if (row.status === "running") kickJob(id);
      else if (row.keyword_status === "running") {
        void keywordKeptImages(id);
      }
    }
  } catch (error) {
    console.error("resume jobs", error);
  }
}

/** Fresh scenes are written inside the job so Start Batch can open at once. */
async function primeCreativeScenes(row: JobRow): Promise<void> {
  if (!openRouterConfigured()) return;
  const plan = readPlan(row);
  const variety = plan.find((slot) => typeof slot.variety === "number")?.variety ?? 0;
  const brief = readBrief(row);
  if (!shouldPlanFreshScenes(variety, usesExactPrompt(brief, variety))) return;
  const count = Math.min(SCENE_CHUNK, row.safety_cap);
  if (count < 1) return;
  const creative = parseCreative({
    visualStyle: row.visual_style,
    lighting: row.lighting,
    framing: row.framing,
    people: row.people,
    copySpace: row.copy_space,
  });
  const scenes = await planThemeScenes({
    brief,
    count,
    variety,
    creative,
    avoid: plan.map((slot) => slot.prompt.slice(0, 180)),
  });
  if (scenes.length < 1) return;
  const next = buildPlan({
    brief,
    modelId: row.model_id,
    safetyCap: count,
    scenes,
    variety,
    creative,
  });
  if (next.length > 0) savePlan(row.id, next);
}

async function runJob(jobId: string): Promise<void> {
  const opening = getJobRow(jobId);
  if (!opening || opening.status !== "running") return;
  if (jobStopped(jobId)) {
    await finishStoppedJob(jobId);
    return;
  }
  try {
    await primeCreativeScenes(opening);
  } catch (error) {
    if (isOpenRouterCreditError(error)) {
      updateJob(jobId, { status: "failed", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
      return;
    }
  }

  const ready = getJobRow(jobId);
  if (!ready || ready.status !== "running") return;
  if (jobStopped(jobId)) {
    await finishStoppedJob(jobId);
    return;
  }
  if (ready.simulation) {
    updateJob(jobId, { status: "failed", error: "This batch cannot continue." });
    return;
  }
  if (isMidjourneyModel(ready.model_id)) await refreshMidjourneyConnection(0);
  const provider = providerForModel(ready.model_id);
  if (!provider || !provider.configured()) {
    updateJob(jobId, {
      status: "failed",
      error:
        provider?.id === "midjourney"
          ? MJ_NOT_CONNECTED
          : provider
            ? `The ${provider.label} API key is missing.`
            : "This model has no provider.",
    });
    return;
  }
  const generationProvider = provider;
  if (!manualCull(ready) && !openRouterConfigured()) {
    updateJob(jobId, {
      status: "failed",
      error: "The OpenRouter API key is missing, so culling cannot run.",
    });
    return;
  }

  const genAbort = new AbortController();
  const qaAbort = new AbortController();
  abortControllers.set(jobId, genAbort);
  qaAbortControllers.set(jobId, qaAbort);

  if (isMidjourneyModel(ready.model_id)) {
    try {
      await runMidjourneyBatch(jobId, generationProvider, genAbort, qaAbort);
    } finally {
      if (abortControllers.get(jobId) === genAbort) abortControllers.delete(jobId);
      if (qaAbortControllers.get(jobId) === qaAbort) qaAbortControllers.delete(jobId);
    }
    return;
  }

  let consecutiveErrors = 0;
  let extensions = 0;
  let creditStop = false;
  let lastError = "";
  let inFlightGen = 0;
  let inFlightQa = 0;
  let pendingWake = false;
  let settle: (() => void) | null = null;
  const reserved = new Set<number>();
  const generations = new Set<Promise<void>>();
  const qaGate = makeGate(QA_CONCURRENCY);

  const notify = () => {
    pendingWake = true;
    const resume = settle;
    settle = null;
    resume?.();
  };
  jobWake.set(jobId, notify);
  const waitTurn = () => {
    if (pendingWake) {
      pendingWake = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      settle = () => {
        pendingWake = false;
        resolve();
      };
    });
  };

  const creativeOf = (row: JobRow) => ({
    visualStyle: row.visual_style,
    lighting: row.lighting,
    framing: row.framing,
    people: row.people,
    copySpace: row.copy_space,
  });

  function startQa(imageId: string, jpeg: Buffer, row: JobRow, scene: string): void {
    inFlightQa += 1;
    void (async () => {
      await acquire(qaGate);
      try {
        if (qaAbort.signal.aborted || jobStopped(jobId)) return;
        const review = await reviewImage(jpeg, readBrief(row), creativeOf(row), scene, qaAbort.signal);
        if (qaAbort.signal.aborted || jobStopped(jobId)) return;
        const kept = settlePendingVerdict(imageId, {
          verdict: review.verdict,
          reason: review.verdict === "keep" ? "No problem found." : redactSecrets(review.reason),
          cullDefects: review.verdict === "reject" ? review.defects : [],
        });
        if (kept) consecutiveErrors = 0;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        if (isOpenRouterCreditError(error)) {
          creditStop = true;
          lastError = OPENROUTER_CREDIT_MESSAGE;
          return;
        }
        settlePendingVerdict(imageId, {
          verdict: "error",
          reason: clientError(error, "Generation failed"),
          verdictSource: "generation",
        });
        consecutiveErrors += 1;
      } finally {
        release(qaGate);
        inFlightQa -= 1;
        notify();
      }
    })();
  }

  for (const image of listImages(jobId)) {
    if (image.verdict !== "pending") continue;
    const stored = getImageRow(image.id);
    if (!stored?.file_rel) {
      settlePendingVerdict(image.id, {
        verdict: "error",
        reason: "Generation failed",
        verdictSource: "generation",
      });
      continue;
    }
    try {
      startQa(image.id, fs.readFileSync(absoluteImagePath(stored.file_rel)), ready, image.prompt);
    } catch (error) {
      settlePendingVerdict(image.id, {
        verdict: "error",
        reason: clientError(error, "Generation failed"),
        verdictSource: "generation",
      });
    }
  }

  function startGen(slot: PlannedPrompt): void {
    inFlightGen += 1;
    reserved.add(slot.index);
    const task = (async () => {
      try {
        const row = getJobRow(jobId);
        if (!row) return;
        const model = getModel(row.model_id);
        const attempt = await generateAttempt({
          jobId,
          provider: generationProvider,
          modelId: row.model_id,
          prompt: slot.prompt,
          aspectRatio: explicitAspectRatio(slot.generateRatio),
          requestedRatio: slot.requestedRatio,
          resolution: generationTier(model),
          quality: model?.quality,
          longSide: clampLongSide(row.long_side),
          signal: genAbort.signal,
        });
        if (attempt.error === OPENROUTER_CREDIT_MESSAGE) {
          creditStop = true;
          lastError = OPENROUTER_CREDIT_MESSAGE;
          insertImage({
            id: attempt.id,
            jobId,
            slotIndex: slot.index,
            prompt: slot.prompt,
            style: slot.style,
            requestedRatio: slot.requestedRatio,
            generateRatio: slot.generateRatio,
            cropped: false,
            fileRel: attempt.relative,
            verdict: "error",
            verdictSource: "generation",
            reason: OPENROUTER_CREDIT_MESSAGE,
          });
          return;
        }
        if (attempt.error === "aborted" || genAbort.signal.aborted || jobStopped(jobId)) return;
        if (attempt.error || !attempt.jpeg || !attempt.relative) {
          consecutiveErrors += 1;
          lastError = attempt.error ?? "Generation failed";
          insertImage({
            id: attempt.id,
            jobId,
            slotIndex: slot.index,
            prompt: slot.prompt,
            style: slot.style,
            requestedRatio: slot.requestedRatio,
            generateRatio: slot.generateRatio,
            cropped: false,
            fileRel: null,
            verdict: "error",
            verdictSource: "generation",
            reason: lastError,
          });
          return;
        }
        consecutiveErrors = 0;
        if (manualCull(row)) {
          insertImage({
            id: attempt.id,
            jobId,
            slotIndex: slot.index,
            prompt: slot.prompt,
            style: slot.style,
            requestedRatio: slot.requestedRatio,
            generateRatio: slot.generateRatio,
            cropped: attempt.cropped,
            fileRel: attempt.relative,
            verdict: "keep",
            verdictSource: "generation",
            reason: "Manual review",
            cullDefects: [],
          });
          return;
        }
        insertImage({
          id: attempt.id,
          jobId,
          slotIndex: slot.index,
          prompt: slot.prompt,
          style: slot.style,
          requestedRatio: slot.requestedRatio,
          generateRatio: slot.generateRatio,
          cropped: attempt.cropped,
          fileRel: attempt.relative,
          verdict: "pending",
          verdictSource: "pending",
          reason: JUDGING_REASON,
          cullDefects: [],
        });
        if (jobStopped(jobId) || qaAbort.signal.aborted) {
          settlePendingVerdict(attempt.id, {
            verdict: "reject",
            reason: STOPPED_QA_REASON,
          });
          return;
        }
        startQa(attempt.id, attempt.jpeg, row, slot.prompt);
      } catch (error) {
        consecutiveErrors += 1;
        lastError = isOpenRouterCreditError(error) ? OPENROUTER_CREDIT_MESSAGE : clientError(error, "Generation failed");
        if (lastError === OPENROUTER_CREDIT_MESSAGE) creditStop = true;
      } finally {
        inFlightGen -= 1;
        reserved.delete(slot.index);
        notify();
      }
    })();
    generations.add(task);
    void task.finally(() => generations.delete(task));
  }

  function launch(): void {
    while (!creditStop && !jobStopped(jobId) && consecutiveErrors < 3) {
      const fresh = getJobRow(jobId);
      if (!fresh || fresh.status !== "running") return;
      const lanes = clampGenerationLanes(fresh.generation_lanes);
      if (inFlightGen >= lanes) return;
      const width = launchWidth({
        lanes: fresh.generation_lanes,
        keptCount: fresh.kept_count,
        inFlightGenerations: inFlightGen,
        inFlightQa,
        targetCount: fresh.target_count,
        attemptCount: fresh.attempt_count,
        safetyCap: fresh.safety_cap,
      });
      if (width < 1) return;
      const slots = selectGenerationSlots({
        plan: readPlan(fresh),
        images: listImages(jobId).map((image) => ({ slotIndex: image.slotIndex, verdict: image.verdict })),
        width: 1,
        reserved: [...reserved],
      });
      const slot = slots[0];
      if (!slot) return;
      startGen(slot);
    }
  }

  try {
    while (!creditStop && !jobStopped(jobId)) {
      const fresh = getJobRow(jobId);
      if (!fresh || fresh.status !== "running") break;
      if (consecutiveErrors >= 3 && inFlightGen === 0 && inFlightQa === 0) break;
      launch();
      const needMore =
        fresh.kept_count + inFlightGen + inFlightQa < fresh.target_count &&
        fresh.attempt_count + inFlightGen < fresh.safety_cap;
      if (inFlightGen === 0 && inFlightQa === 0 && !needMore) break;
      if (inFlightGen === 0 && inFlightQa === 0 && needMore) {
        let extended = false;
        try {
          extended = extensions < 40 && (await extendPlan(fresh));
        } catch (error) {
          if (isOpenRouterCreditError(error)) {
            creditStop = true;
            lastError = OPENROUTER_CREDIT_MESSAGE;
            break;
          }
        }
        if (!extended) break;
        extensions += 1;
        continue;
      }
      await waitTurn();
    }
    if (!jobStopped(jobId) && !creditStop) {
      while ((inFlightGen > 0 || inFlightQa > 0) && !jobStopped(jobId) && !creditStop) {
        launch();
        if (inFlightGen === 0 && inFlightQa === 0) break;
        await waitTurn();
      }
    }
  } finally {
    if (abortControllers.get(jobId) === genAbort) abortControllers.delete(jobId);
    if (qaAbortControllers.get(jobId) === qaAbort) qaAbortControllers.delete(jobId);
    if (jobWake.get(jobId) === notify) jobWake.delete(jobId);
  }

  if (jobStopped(jobId)) {
    await Promise.allSettled([...generations]);
    await finishStoppedJob(jobId);
    return;
  }
  if (creditStop) {
    updateJob(jobId, {
      status: "failed",
      error: OPENROUTER_CREDIT_MESSAGE,
      pipelineStage: "generate",
    });
    return;
  }
  const finished = getJobRow(jobId);
  if (consecutiveErrors >= 3 && finished && finished.kept_count < finished.target_count) {
    updateJob(jobId, {
      status: "failed",
      error: lastError || "Generation failed",
      pipelineStage: "generate",
    });
    return;
  }
  await finishAfterGeneration(jobId, "done");
}

type ImageProvider = NonNullable<ReturnType<typeof providerForModel>>;

type StoredImage = {
  id: string;
  error: string | null;
  relative: string | null;
  jpeg: Buffer | null;
  cropped: boolean;
};

async function persistGenerated(input: {
  jobId: string;
  raw: Buffer;
  requestedRatio: string;
  longSide: number;
}): Promise<StoredImage> {
  const imageId = crypto.randomUUID();
  try {
    const fitted = await fitToRatio(input.raw, input.requestedRatio, input.longSide);
    const relative = path.join("jobs", input.jobId, `${imageId}.jpg`);
    const absolute = absoluteImagePath(relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absoluteImagePath(engineFileRel(relative)), await engineJpeg(input.raw));
    fs.writeFileSync(absolute, fitted.jpeg);
    return { id: imageId, error: null, relative, jpeg: fitted.jpeg, cropped: fitted.cropped };
  } catch (error) {
    return {
      id: imageId,
      error: clientError(error, "Generation failed"),
      relative: null,
      jpeg: null,
      cropped: false,
    };
  }
}

/**
 * Midjourney jobs stay on the 1–5 cap. Each job is four files.
 * Defects are dropped before max-per-series, then the highest scores are kept.
 * Other models do not enter this loop.
 */
async function runMidjourneyBatch(
  jobId: string,
  provider: ImageProvider,
  genAbort: AbortController,
  qaAbort: AbortController,
): Promise<void> {
  const opening = getJobRow(jobId);
  if (!opening) return;
  const settings = readMidjourneySettings(opening.mj_json);
  const manual = manualCull(opening);
  const qaGate = makeGate(QA_CONCURRENCY);
  const reserved = new Set<number>();
  const details = new Map<string, { reason: string; cullDefects: CullDefect[] }>();
  let failures = 0;
  let creditStop = false;
  let lastError = "";

  const creativeOf = (row: JobRow) => ({
    visualStyle: row.visual_style,
    lighting: row.lighting,
    framing: row.framing,
    people: row.people,
    copySpace: row.copy_space,
  });

  function pickSlot(row: JobRow): PlannedPrompt | null {
    return (
      selectGenerationSlots({
        plan: readPlan(row),
        images: listImages(jobId).map((image) => ({ slotIndex: image.slotIndex, verdict: image.verdict })),
        width: 1,
        reserved: [...reserved],
      })[0] ?? null
    );
  }

  const outcome = await driveMidjourneyJobs({
    targetCount: opening.target_count,
    safetyCap: opening.safety_cap,
    jobCap: clampMidjourneyJobs(opening.generation_lanes),
    maxKeep: manual ? MJ_IMAGES_PER_JOB : settings.maxKeep,
    initialKept: opening.kept_count,
    initialAttempts: opening.attempt_count,
    stopped: () => jobStopped(jobId) || genAbort.signal.aborted,
    onSettled: (images, chosen) => {
      const chosenSet = new Set(chosen);
      for (const image of images) {
        const detail = details.get(image.id);
        if (!detail) continue;
        if (chosenSet.has(image.id)) {
          settlePendingVerdict(image.id, {
            verdict: "keep",
            reason: manual ? "Manual review" : "No problem found.",
            cullDefects: [],
          });
          continue;
        }
        if (image.defect) {
          settlePendingVerdict(image.id, {
            verdict: "reject",
            reason: detail.reason,
            cullDefects: detail.cullDefects,
            verdictSource: detail.reason === STOPPED_QA_REASON ? "qa" : "qa",
          });
          continue;
        }
        const similar = chosen.some(
          (id) => image.similarTo?.includes(id) || images.find((peer) => peer.id === id)?.similarTo?.includes(image.id),
        );
        settlePendingVerdict(image.id, {
          verdict: "reject",
          reason: chosen.length === 0 ? SERIES_TARGET_REASON : similar ? SERIES_SIMILAR_REASON : SERIES_RANK_REASON,
        });
      }
      if (!manual && chosen.length > 0) void syncKeptExports(jobId);
    },
    nextSeries: async () => {
      if (genAbort.signal.aborted || jobStopped(jobId)) return { kind: "stop" };
      const fresh = getJobRow(jobId);
      if (!fresh || fresh.status !== "running") return { kind: "stop" };
      let slot = pickSlot(fresh);
      if (!slot) {
        try {
          const extended = await extendPlan(fresh);
          if (!extended) return null;
        } catch (error) {
          if (isOpenRouterCreditError(error)) {
            creditStop = true;
            return { kind: "stop", error: OPENROUTER_CREDIT_MESSAGE };
          }
          failures += 1;
          lastError = clientError(error, "Generation failed");
          return failures >= 3 ? { kind: "stop", error: lastError } : { kind: "again" };
        }
        const newer = getJobRow(jobId);
        if (!newer) return null;
        slot = pickSlot(newer);
        if (!slot) return null;
      }
      reserved.add(slot.index);
      const promptSlot = slot;
      try {
        if (!provider.generateSeries) return { kind: "stop", error: "Midjourney did not return four images." };
        const aspect = explicitAspectRatio(promptSlot.requestedRatio);
        const buffers = await provider.generateSeries({
          modelId: fresh.model_id,
          prompt: accompanyMidjourneyPrompt(promptSlot.prompt, settings, aspect),
          aspectRatio: aspect,
          signal: genAbort.signal,
          midjourneyMode: midjourneySubmitMode(settings.speed),
        });
        if (genAbort.signal.aborted || jobStopped(jobId)) return { kind: "stop" };
        if (!buffers || buffers.length !== MJ_IMAGES_PER_JOB) {
          failures += 1;
          lastError = "Midjourney did not return four images.";
          return failures >= 3 ? { kind: "stop", error: lastError } : { kind: "again" };
        }
        const stored: StoredImage[] = [];
        for (const raw of buffers) {
          const saved = await persistGenerated({
            jobId,
            raw,
            requestedRatio: promptSlot.requestedRatio,
            longSide: clampLongSide(fresh.long_side),
          });
          if (saved.error || !saved.jpeg || !saved.relative) {
            failures += 1;
            lastError = saved.error ?? "Generation failed";
            return failures >= 3 ? { kind: "stop", error: lastError } : { kind: "again" };
          }
          stored.push(saved);
        }
        for (const saved of stored) {
          insertImage({
            id: saved.id,
            jobId,
            slotIndex: promptSlot.index,
            prompt: promptSlot.prompt,
            style: promptSlot.style,
            requestedRatio: promptSlot.requestedRatio,
            generateRatio: promptSlot.generateRatio,
            cropped: saved.cropped,
            fileRel: saved.relative,
            verdict: "pending",
            verdictSource: "pending",
            reason: manual ? "Manual review" : JUDGING_REASON,
            cullDefects: [],
          });
        }
        if (manual) {
          failures = 0;
          return {
            kind: "images",
            images: stored.map((saved) => {
              details.set(saved.id, { reason: "Manual review", cullDefects: [] });
              return { id: saved.id, defect: false, score: 100 };
            }),
          };
        }
        const images = await Promise.all(
          stored.map(async (saved) => {
            await acquire(qaGate);
            try {
              if (qaAbort.signal.aborted || jobStopped(jobId)) {
                details.set(saved.id, { reason: STOPPED_QA_REASON, cullDefects: [] });
                return { id: saved.id, defect: true, score: 0, visualGroup: "" };
              }
              const review = await reviewImage(
                saved.jpeg as Buffer,
                readBrief(fresh),
                creativeOf(fresh),
                promptSlot.prompt,
                qaAbort.signal,
              );
              const defect = review.verdict !== "keep";
              details.set(saved.id, {
                reason: defect ? review.reason : "No problem found.",
                cullDefects: defect ? review.defects : [],
              });
              return { id: saved.id, defect, score: review.score ?? 0, visualGroup: review.visualGroup ?? "" };
            } catch (error) {
              if (isOpenRouterCreditError(error)) {
                creditStop = true;
                details.set(saved.id, { reason: OPENROUTER_CREDIT_MESSAGE, cullDefects: [] });
                return { id: saved.id, defect: true, score: 0, visualGroup: "" };
              }
              if (error instanceof Error && error.name === "AbortError") {
                details.set(saved.id, { reason: STOPPED_QA_REASON, cullDefects: [] });
                return { id: saved.id, defect: true, score: 0, visualGroup: "" };
              }
              details.set(saved.id, { reason: clientError(error, "Generation failed"), cullDefects: [] });
              return { id: saved.id, defect: true, score: 0, visualGroup: "" };
            } finally {
              release(qaGate);
            }
          }),
        );
        if (creditStop) return { kind: "stop", error: OPENROUTER_CREDIT_MESSAGE };
        if (jobStopped(jobId) || qaAbort.signal.aborted) return { kind: "stop" };
        const prints = await Promise.all(stored.map((saved) => visualPrint(saved.jpeg as Buffer).catch(() => null)));
        const links = linkSimilar(
          images.map((image) => image.id),
          (left, right) => {
            const a = images[left];
            const b = images[right];
            if (!a || !b || a.defect || b.defect) return false;
            const sameGroup = Boolean(a.visualGroup && a.visualGroup === b.visualGroup);
            const leftPrint = prints[left];
            const rightPrint = prints[right];
            const pixels = leftPrint && rightPrint ? visualSimilarity(leftPrint, rightPrint) >= SIMILAR_THRESHOLD : false;
            return sameGroup || pixels;
          },
        );
        failures = 0;
        return {
          kind: "images",
          images: images.map((image, index) => ({
            id: image.id,
            defect: image.defect,
            score: image.score,
            similarTo: links[index] ?? [],
          })),
        };
      } catch (error) {
        if (isMidjourneySessionError(error)) throw error;
        if (error instanceof Error && (error.name === "AbortError" || genAbort.signal.aborted)) return { kind: "stop" };
        if (isOpenRouterCreditError(error)) {
          creditStop = true;
          return { kind: "stop", error: OPENROUTER_CREDIT_MESSAGE };
        }
        failures += 1;
        lastError = clientError(error, "Generation failed");
        return failures >= 3 ? { kind: "stop", error: lastError } : { kind: "again" };
      } finally {
        reserved.delete(promptSlot.index);
      }
    },
  });

  if (jobStopped(jobId) || genAbort.signal.aborted) {
    await finishStoppedJob(jobId);
    return;
  }
  if (creditStop || outcome.error === OPENROUTER_CREDIT_MESSAGE) {
    rejectPendingImages(jobId, OPENROUTER_CREDIT_MESSAGE);
    updateJob(jobId, { status: "failed", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
    return;
  }
  if (outcome.error === MJ_SESSION_EXPIRED || outcome.error === MJ_NOT_CONNECTED) {
    rejectPendingImages(jobId, outcome.error);
    updateJob(jobId, {
      status: "failed",
      error: outcome.error,
      pipelineStage: "generate",
    });
    return;
  }
  const finished = getJobRow(jobId);
  if (outcome.error && finished && finished.kept_count < finished.target_count) {
    rejectPendingImages(jobId, outcome.error);
    updateJob(jobId, {
      status: "failed",
      error: outcome.error,
      pipelineStage: "generate",
    });
    return;
  }
  await finishAfterGeneration(jobId, "done");
}

async function generateAttempt(input: {
  jobId: string;
  provider: ImageProvider;
  modelId: string;
  prompt: string;
  aspectRatio: string;
  requestedRatio: string;
  resolution: string | undefined;
  quality: string | undefined;
  longSide: number;
  signal?: AbortSignal;
}): Promise<StoredImage> {
  try {
    const raw = await input.provider.generate({
      modelId: input.modelId,
      prompt: input.prompt,
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      quality: input.quality,
      signal: input.signal,
    });
    return persistGenerated({
      jobId: input.jobId,
      raw,
      requestedRatio: input.requestedRatio,
      longSide: input.longSide,
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "AbortError" || input.signal?.aborted)) {
      return { id: crypto.randomUUID(), error: "aborted", relative: null, jpeg: null, cropped: false };
    }
    return {
      id: crypto.randomUUID(),
      error: clientError(error, "Generation failed"),
      relative: null,
      jpeg: null,
      cropped: false,
    };
  }
}

type UpscaleTask = {
  imageId: string;
  source: string;
  meta: PhotoKeyworderMetadata;
  agencyRel: string;
  exportIndex: number;
  serialRetry: boolean;
};

async function upscalePending(
  jobId: string,
  tasks: UpscaleTask[],
  alreadyDone: number,
): Promise<{ ok: number; failed: number; lastError: string }> {
  let lanes = UPSCALE_LANES;
  let done = alreadyDone;
  const total = alreadyDone + tasks.length;
  const queue = tasks.map((task) => ({ ...task }));
  let ok = 0;
  let failed = 0;
  let lastError = "";
  beginUpscale(jobId, done, total);
  try {
    while (queue.length > 0) {
      const width = Math.min(lanes, UPSCALE_LANES, queue.length);
      const batch = queue.splice(0, width);
      const results = await Promise.all(
        batch.map(async (task) => {
          try {
            await upscaleToAgency(task.source, absoluteImagePath(task.agencyRel), task.meta);
            return { task, error: null as unknown };
          } catch (error) {
            return { task, error };
          }
        }),
      );
      let vulkan = false;
      const retry: UpscaleTask[] = [];
      for (const result of results) {
        if (!result.error) {
          try {
            const dest = publishAgencyJpeg(
              absoluteImagePath(result.task.agencyRel),
              agencyExportName({ index: result.task.exportIndex, title: result.task.meta.title }),
              getJobRow(jobId)?.output_folder || readLocalSettings().outputFolder,
            );
            saveImageExportPath(result.task.imageId, dest);
            saveImageAgency(result.task.imageId, result.task.agencyRel);
            saveImageUpscaleStatus(result.task.imageId, "done");
            ok += 1;
            done += 1;
            beginUpscale(jobId, done, total);
          } catch (error) {
            failed += 1;
            lastError = clientError(
              error,
              `Ingrandimento locale non riuscito. ${NOT_THE_AGENCY_FILE}`,
            );
          }
          continue;
        }
        const message =
          result.error instanceof UpscaleError
            ? result.error.message
            : clientError(result.error, `Ingrandimento locale non riuscito. ${NOT_THE_AGENCY_FILE}`);
        if (message === VULKAN_MISSING) {
          failed += 1;
          lastError = message;
          vulkan = true;
          continue;
        }
        if (isGpuMemoryFailure(message) && !result.task.serialRetry && lanes > 1) {
          lanes = nextUpscaleLanes(lanes, true);
          retry.push({ ...result.task, serialRetry: true });
          continue;
        }
        failed += 1;
        lastError = message;
      }
      if (vulkan) {
        failed += retry.length;
        break;
      }
      if (retry.length > 0) queue.unshift(...retry);
    }
  } finally {
    endUpscale(jobId);
  }
  return { ok, failed, lastError };
}

/** Turn 4x on for a finished batch and export the kept files again at 4x. */
export async function upscaleKeptNow(jobId: string): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;
  setJobUpscaleEnabled(jobId, true);
  if (row.status === "running" && (row.pipeline_stage === "generate" || row.pipeline_stage === "keyword")) return;
  updateJob(jobId, { pipelineStage: "export" });
  await deliverBatch(jobId);
  if (!jobStopped(jobId)) updateJob(jobId, { pipelineStage: "done" });
}

export async function keywordKeptImages(jobId: string): Promise<void> {
  const locks = keywordSet();
  if (locks.has(jobId)) return;
  locks.add(jobId);
  try {
    const row = getJobRow(jobId);
    if (!row) return;
    if (row.status === "running" && (row.pipeline_stage === "generate" || !row.pipeline_stage)) return;
    const images = listImages(jobId).filter((image) => image.verdict === "keep");
    if (images.length === 0) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "No kept images to send to PhotoKeyworder.",
        keywordCredits: row.keyword_credits,
      });
      return;
    }
    await deliverBatch(jobId);
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
