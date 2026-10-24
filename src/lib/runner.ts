import fs from "node:fs";
import path from "node:path";
import { engineFileRel, engineJpeg, fitToRatio } from "./crop";
import { parseCreative } from "./creative";
import {
  absoluteImagePath,
  dataDir,
  getImageRow,
  getJobRow,
  insertImage,
  listImages,
  listRunningJobIds,
  readBrief,
  readPlan,
  saveImageAgency,
  saveImageKeywords,
  saveImageUpscaleStatus,
  savePlan,
  setJobUpscaleEnabled,
  updateJob,
} from "./db";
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
import { SCENE_CHUNK, planThemeScenes } from "./scene-plan";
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
import type { PlannedPrompt } from "./types";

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

export const USER_STOP_MESSAGE = "Batch stopped by user";

const stopFlags = new Set<string>();
const abortControllers = new Map<string, AbortController>();

export function requestStop(jobId: string): void {
  stopFlags.add(jobId);
  abortControllers.get(jobId)?.abort();
  const row = getJobRow(jobId);
  if (row?.status === "running") {
    updateJob(jobId, { status: "stopped", error: USER_STOP_MESSAGE });
  }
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

/** Images to launch now. Close to the target, this drops to one at a time. */
export function waveSize(concurrency: number, needed: number): number {
  const lanes = clampGenerationLanes(concurrency);
  const remaining = Math.floor(needed);
  if (remaining < 1) return 0;
  if (remaining <= 2) return 1;
  return Math.min(lanes, remaining);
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
}): PlannedPrompt[] {
  const width = Math.max(0, Math.floor(input.width));
  if (width < 1) return [];
  const kept = new Set<number>();
  const rejects = new Map<number, number>();
  for (const image of input.images) {
    if (!Number.isInteger(image.slotIndex)) continue;
    if (image.verdict === "keep") kept.add(image.slotIndex);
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

const batchDelivery = new Set<string>();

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

async function exportKeptFiles(jobId: string, upscaleEnabled: boolean): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;
  const folder = row.output_folder?.trim() || readLocalSettings().outputFolder;
  const keeps = listImages(jobId)
    .filter((image) => image.verdict === "keep")
    .sort((left, right) => left.slotIndex - right.slotIndex);
  const csvRows: { filename: string; title: string; description: string; keywords: string[] }[] = [];
  if (!upscaleEnabled) {
    keeps.forEach((image, index) => {
      const filename = agencyExportName({ index, title: image.title || "image" });
      if (!image.title || !(image.keywords?.length)) return;
      csvRows.push({
        filename,
        title: image.title,
        description: image.description ?? image.title,
        keywords: image.keywords ?? [],
      });
      if (image.agencyReady) return;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel || !folder) return;
      try {
        publishAgencyJpeg(absoluteImagePath(stored.file_rel), filename, folder);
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
      if (!image.title || !(image.keywords?.length)) return;
      const filename = agencyExportName({ index, title: image.title });
      csvRows.push({
        filename,
        title: image.title,
        description: image.description ?? image.title,
        keywords: image.keywords ?? [],
      });
      if (image.agencyReady && image.upscaleStatus !== "skipped") return;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel) return;
      tasks.push({
        imageId: image.id,
        source: absoluteImagePath(stored.file_rel),
        meta: {
          title: image.title,
          description: image.description ?? image.title,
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
      const result = await upscalePending(jobId, tasks, keeps.filter((image) => image.agencyReady).length);
      if (result.failed > 0) pipelineFor(jobId).lastError = result.lastError;
    }
  }
  if (folder && csvRows.length > 0) {
    try {
      writeKeywordCsv(folder, csvRows);
    } catch (error) {
      pipelineFor(jobId).lastError = clientError(error, "Could not write the keyword CSV.");
    }
  }
}

function manualCull(row: { culling_mode?: string | null }): boolean {
  return row.culling_mode === "manual";
}

/** Step 2 then step 3. Generation must already be finished. Final JPEGs are written only after keywording. */
async function deliverBatch(jobId: string): Promise<void> {
  if (batchDelivery.has(jobId)) return;
  batchDelivery.add(jobId);
  try {
    const row = getJobRow(jobId);
    if (!row) return;
    const keeps = listImages(jobId).filter((image) => image.verdict === "keep");
    if (keeps.length === 0) return;
    if (!photoKeyworderConfigured() && !openRouterConfigured()) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "The PhotoKeyworder API key is missing.",
        pipelineStage: "keyword",
      });
      return;
    }
    updateJob(jobId, { keywordStatus: "running", keywordError: null, pipelineStage: "keyword" });
    const pipe = pipelineFor(jobId);
    const pending = keeps.filter((image) => !(image.title && (image.keywords?.length ?? 0) > 0));
    await mapPool(pending, PK_CONCURRENCY, (image) => keywordOne(jobId, image.id, pipe));
    await settleDelivery(jobId);
    updateJob(jobId, { pipelineStage: "export" });
    await exportKeptFiles(jobId, row.upscale_enabled !== 0);
  } finally {
    endUpscale(jobId);
  }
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

/** Creative and Weird plans are written inside the job so Start Batch can open at once. */
async function primeCreativeScenes(row: JobRow): Promise<void> {
  const plan = readPlan(row);
  const variety = plan.find((slot) => typeof slot.variety === "number")?.variety ?? 0;
  if (variety < 0.5) return;
  const count = Math.min(SCENE_CHUNK, row.safety_cap);
  if (count < 1) return;
  const brief = readBrief(row);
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
  let consecutiveErrors = 0;
  let extensions = 0;
  let scenesPrimed = false;

  while (true) {
    const row = getJobRow(jobId);
    if (!row) return;
    if (row.status === "failed" || row.status === "done") return;
    if (jobStopped(jobId) || row.status === "stopped") {
      await finishAfterGeneration(jobId, "stopped");
      return;
    }
    if (row.status !== "running") return;
    if (!scenesPrimed) {
      scenesPrimed = true;
      try {
        await primeCreativeScenes(row);
      } catch (error) {
        if (isOpenRouterCreditError(error)) {
          updateJob(jobId, { status: "failed", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
          return;
        }
      }
    }
    if (row.simulation) {
      updateJob(jobId, {
        status: "failed",
        error: "This batch cannot continue.",
      });
      return;
    }
    if (row.kept_count >= row.target_count || row.attempt_count >= row.safety_cap) {
      await finishAfterGeneration(jobId, jobStopped(jobId) ? "stopped" : "done");
      return;
    }

    const plan = readPlan(row);
    const images = listImages(jobId);
    const width = generationWidth({
      lanes: row.generation_lanes,
      attemptCount: row.attempt_count,
      safetyCap: row.safety_cap,
      remainingNeeded: row.target_count - row.kept_count,
    });
    const slots = selectGenerationSlots({
      plan,
      images: images.map((image) => ({ slotIndex: image.slotIndex, verdict: image.verdict })),
      width,
    });
    if (slots.length < 1) {
      let extended = false;
      try {
        extended = extensions < 40 && (await extendPlan(row));
      } catch (error) {
        if (isOpenRouterCreditError(error)) {
          updateJob(jobId, { status: "failed", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
          return;
        }
      }
      if (!extended) {
        await finishAfterGeneration(jobId, jobStopped(jobId) ? "stopped" : "done");
        return;
      }
      extensions += 1;
      continue;
    }

    const provider = providerForModel(row.model_id);
    if (!provider?.configured()) {
      updateJob(jobId, {
        status: "failed",
        error: provider
          ? `The ${provider.label} API key is missing.`
          : "This model has no provider.",
      });
      return;
    }
    if (!manualCull(row) && !openRouterConfigured()) {
      updateJob(jobId, {
        status: "failed",
        error: "The OpenRouter API key is missing, so culling cannot run.",
      });
      return;
    }

    const brief = readBrief(row);
    const model = getModel(row.model_id);
    const controller = new AbortController();
    abortControllers.set(jobId, controller);
    let batchErrors = 0;
    let batchHadSuccess = false;
    let lastError = "";
    let creditStop = false;
    const settleLane = async (slot: (typeof slots)[number]) => {
      if (creditStop || jobStopped(jobId)) return;
      const attempt = await generateAttempt({
        jobId,
        provider,
        modelId: row.model_id,
        prompt: slot.prompt,
        aspectRatio: explicitAspectRatio(slot.generateRatio),
        requestedRatio: slot.requestedRatio,
        resolution: generationTier(model),
        quality: model?.quality,
        longSide: clampLongSide(row.long_side),
        signal: controller.signal,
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
      if (attempt.error === "aborted") return;
      if (attempt.error || !attempt.jpeg || !attempt.relative) {
        batchErrors += 1;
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

      try {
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
          batchHadSuccess = true;
          return;
        }
        const review = await reviewImage(
          attempt.jpeg,
          brief,
          {
            visualStyle: row.visual_style,
            lighting: row.lighting,
            framing: row.framing,
            people: row.people,
            copySpace: row.copy_space,
          },
          slot.prompt,
        );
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
          verdict: review.verdict,
          verdictSource: "qa",
          reason: review.verdict === "keep" ? "No problem found." : redactSecrets(review.reason),
          cullDefects: review.verdict === "reject" ? review.defects : [],
        });
        batchHadSuccess = true;
      } catch (error) {
        batchErrors += 1;
        lastError = isOpenRouterCreditError(error)
          ? OPENROUTER_CREDIT_MESSAGE
          : clientError(error, "Generation failed");
        if (lastError === OPENROUTER_CREDIT_MESSAGE) creditStop = true;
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
          verdict: "error",
          verdictSource: "generation",
          reason: lastError,
        });
      }
    };
    try {
      await Promise.all(slots.map((slot) => settleLane(slot)));
    } finally {
      if (abortControllers.get(jobId) === controller) abortControllers.delete(jobId);
    }

    if (jobStopped(jobId)) {
      await finishAfterGeneration(jobId, "stopped");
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
    if (batchHadSuccess) consecutiveErrors = 0;
    else consecutiveErrors += batchErrors;
    if (consecutiveErrors >= 3) {
      updateJob(jobId, {
        status: "failed",
        error: lastError || "Generation failed",
        pipelineStage: "generate",
      });
      return;
    }
  }
}

type ImageProvider = NonNullable<ReturnType<typeof providerForModel>>;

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
}): Promise<{
  id: string;
  error: string | null;
  relative: string | null;
  jpeg: Buffer | null;
  cropped: boolean;
}> {
  const imageId = crypto.randomUUID();
  try {
    const raw = await input.provider.generate({
      modelId: input.modelId,
      prompt: input.prompt,
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      quality: input.quality,
      signal: input.signal,
    });
    const fitted = await fitToRatio(raw, input.requestedRatio, input.longSide);
    const relative = path.join("jobs", input.jobId, `${imageId}.jpg`);
    const absolute = absoluteImagePath(relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absoluteImagePath(engineFileRel(relative)), await engineJpeg(raw));
    fs.writeFileSync(absolute, fitted.jpeg);
    return {
      id: imageId,
      error: null,
      relative,
      jpeg: fitted.jpeg,
      cropped: fitted.cropped,
    };
  } catch (error) {
    if (error instanceof Error && (error.name === "AbortError" || input.signal?.aborted)) {
      return { id: imageId, error: "aborted", relative: null, jpeg: null, cropped: false };
    }
    return {
      id: imageId,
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
            publishAgencyJpeg(
              absoluteImagePath(result.task.agencyRel),
              agencyExportName({ index: result.task.exportIndex, title: result.task.meta.title }),
              getJobRow(jobId)?.output_folder || readLocalSettings().outputFolder,
            );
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
  batchDelivery.delete(jobId);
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
    if (!runningSet().has(jobId)) batchDelivery.delete(jobId);
    await deliverBatch(jobId);
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
