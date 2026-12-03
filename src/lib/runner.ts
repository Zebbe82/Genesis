import fs from "node:fs";
import path from "node:path";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import { appendBatchLog } from "./batch-log";
import { labEnabled } from "./lab-enabled";
import { accountingObserver, reconcileQaCosts } from "./qa-costs";
import { rememberDecision } from "./culling-history";
import { fileDigest } from "./folder-files";
import { previewFilename, publishPreview, replacePreview, replaceTrackedExport } from "./preview-files";
import { engineFileRel, engineJpeg, fitToRatio } from "./crop";
import { parseCreative } from "./creative";
import { parseBackground, type Background } from "./background";
import {
  absoluteImagePath,
  canJudgeSaved,
  canResumeStopped,
  clearImageExportPath,
  clearImagePreviewPath,
  dataDir,
  finishMidjourneyDownload,
  getImageRow,
  getJobRow,
  hasSavedCullingCandidates,
  insertImage,
  isCreditPaused,
  keywordingForJob,
  keywordJobsToReconnect,
  exportedKeywordsInFolder,
  listImages,
  listPendingMidjourneyJobs,
  listRunningJobIds,
  readBrief,
  readPlan,
  recognizeLegacyKeywordPauses,
  rejectPendingImages,
  rememberMidjourneyJob,
  restartBatch,
  completeImageExport,
  saveImageKeywords,
  stageImageKeywords,
  saveImageUpscaleStatus,
  saveMidjourneyReview,
  savePlan,
  setImageVerdict,
  setJobUpscaleEnabled,
  setGenerationActivity,
  settlePendingVerdict,
  toJobView,
  updateJob,
} from "./db";
import {
  MJ_IMAGES_PER_JOB,
  MJ_NOT_CONNECTED,
  MJ_SESSION_EXPIRED,
  MJ_VERIFICATION_PENDING,
  MJ_VERIFICATION_REQUIRED,
  SERIES_RANK_REASON,
  SERIES_SIMILAR_REASON,
  SERIES_TARGET_REASON,
  accompanyMidjourneyPrompt,
  clampMidjourneyJobs,
  driveMidjourneyJobs,
  isMidjourneyModel,
  isMidjourneySessionError,
  isMidjourneyJobError,
  MidjourneyJobError,
  midjourneySubmitMode,
  readMidjourneySettings,
  refreshMidjourneyConnection,
  refreshMidjourneyLink,
  selectSeriesKeeps,
  type SeriesImage,
} from "./midjourney";
import { PRIMARY_CULL_MODEL, getModel } from "./models";
import { writeStockMetadata } from "./metadata";
import { OPENROUTER_CREDIT_MESSAGE, OpenRouterImageError, isOpenRouterCreditError, openRouterConfigured, openRouterKeyRejection } from "./openrouter";
import {
  keywordImage,
  PHOTOKEYWORDER_CREDIT_MESSAGE,
  PhotoKeyworderError,
} from "./photokeyworder";
import { keywordConnectionId, readPhotoKeyworderSession, type PhotoKeyworderCredential } from "./photokeyworder-credentials";
import { buildPlan, distinctPrompts } from "./planner";
import { SCENE_CHUNK, planThemeScenes, shouldPlanFreshScenes, usesExactPrompt } from "./scene-plan";
import { SIMILAR_THRESHOLD, linkSimilar, visualPrint, visualSimilarity } from "./series-similarity";
import { startBlocker } from "./preflight";
import { providerForModel } from "./providers";
import { reviewImage, type ReviewResult } from "./qa";
import { QA_DOUBT_REASON, QA_ERROR_REASON } from "./cull-reason";
import { STOPPED_QA_REASON, USER_STOP_MESSAGE } from "./user-messages";
import { redactSecrets } from "./redact";
import { imageLongSide, explicitAspectRatio } from "./ratios";
import { readLocalSettings, agencyExportName, publishAgencyJpeg, writeKeywordCsv } from "./settings";
import {
  NOT_THE_AGENCY_FILE,
  UpscaleError,
  VULKAN_MISSING,
  isGpuMemoryFailure,
  upscaleToAgency,
} from "./upscale";
import { beginUpscale, endUpscale } from "./upscale-progress";
import { upscaleMode, type UpscaleMode } from "./export-resolution";
import type { JobRow } from "./db";
import type { PhotoKeyworderMetadata } from "./photokeyworder";
import { DEFAULT_KEYWORDING_OPTIONS } from "./keywording-options";
import type { CullDefect, JobView, PlannedPrompt } from "./types";

const globalRun = globalThis as unknown as {
  __lottoRunning?: Set<string>;
  __lottoKeywording?: Set<string>;
  __lottoResuming?: Set<string>;
  __lottoDeliveryTails?: Map<string, Promise<void>>;
  __lottoControllers?: Map<string, { generation: AbortController; qa: AbortController }>;
  __lottoJobWake?: Map<string, () => void>;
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

function logBatch(jobId: string, level: "INFO" | "WARN" | "ERROR", message: string): void {
  const row = getJobRow(jobId);
  if (row) appendBatchLog(row, level, message);
}

async function inspectImage(jobId: string, imageId: string, ...args: Parameters<typeof reviewImage>): Promise<Awaited<ReturnType<typeof reviewImage>>> {
  const started = Date.now();
  const judgeModel = PRIMARY_CULL_MODEL;
  const result = await reviewImage(args[0], args[1], args[2], args[3], args[4],
    (level, message) => logBatch(jobId, level, `Judge ${imageId}: ${message}`),
    accountingObserver("batch", jobId, imageId));
  rememberDecision(fileDigest(args[0]), jobId, result);
  logBatch(jobId, "INFO", `Judge ${imageId}: model=${result.judgeModel ?? judgeModel}; ${result.verdict}; ${Date.now() - started} ms; ${result.reason}`);
  return result;
}

function removeGeneratedPreview(imageId: string): void {
  const image = getImageRow(imageId);
  const row = image ? getJobRow(image.job_id) : null;
  if (!image?.preview_path || !row?.output_folder || image.export_path === image.preview_path) return;
  const expected = path.join(path.resolve(row.output_folder), previewFilename(row.id, image.id));
  if (path.resolve(image.preview_path) !== expected) return;
  try {
    if (fs.existsSync(expected)) fs.unlinkSync(expected);
    clearImagePreviewPath(imageId);
  } catch (error) {
    logBatch(row.id, "WARN", `Could not remove rejected preview ${imageId}: ${clientError(error, "file unavailable")}`);
  }
}

function publishImageExport(jobId: string, imageId: string, source: string, index: number, title: string, folder: string | null): string {
  const image = getImageRow(imageId);
  if (image?.preview_path && folder) return replacePreview(source, image.preview_path, folder, jobId, imageId);
  if (image?.export_path && folder) return replaceTrackedExport(source, image.export_path, folder);
  return publishAgencyJpeg(source, agencyExportName({ index, title }), folder);
}

const PK_EMPTY = PHOTOKEYWORDER_CREDIT_MESSAGE;
const PK_RECONNECT = "Reconnect PhotoKeyworder to resume keywording the remaining images.";

/** Choices on the form. Anything else stays at 2. */
export const GENERATION_LANE_CHOICES = [1, 2, 4, 8, 10] as const;

/** Two Nomos8k upscales. Never three. Drops to one after a GPU memory failure. */
export const UPSCALE_LANES = 2;

/** A prompt is abandoned after this many culling rejects. */
export const PROMPT_REJECT_LIMIT = 2;

/** PhotoKeyworder requests in flight for one batch. */
export const PK_CONCURRENCY = 10;

/** Parallel quality checks. Generation does not wait on these. */
export const QA_CONCURRENCY = 10;

export { STOPPED_QA_REASON, USER_STOP_MESSAGE } from "./user-messages";

export const JUDGING_REASON = "Judging QA...";

const controllers = globalRun.__lottoControllers ??= new Map();
const jobWake = globalRun.__lottoJobWake ??= new Map();

function wakeJob(jobId: string): void {
  jobWake.get(jobId)?.();
}

export function requestStop(jobId: string): Promise<void> {
  const row = getJobRow(jobId);
  if (row?.status !== "running") return Promise.resolve();
  const active = controllers.get(jobId);
  active?.generation.abort();
  active?.qa.abort();
  if (!row.lab_sample) rejectPendingImages(jobId, STOPPED_QA_REASON);
  const deliver = !row.cull_saved_only && !manualCull(row) && row.kept_count > 0;
  updateJob(jobId, {
    status: "stopped",
    error: USER_STOP_MESSAGE,
    pipelineStage: deliver ? "keyword" : manualCull(row) ? "generate" : "done",
  });
  wakeJob(jobId);
  if (runningSet().has(jobId)) return Promise.resolve();
  return finishStoppedJob(jobId);
}

function jobStopped(jobId: string): boolean {
  return getJobRow(jobId)?.status === "stopped";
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

const deliveryTails = globalRun.__lottoDeliveryTails ??= new Map<string, Promise<void>>();

function enqueueDelivery(jobId: string, work: () => Promise<void>): Promise<void> {
  const previous = deliveryTails.get(jobId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.then(() => undefined, () => undefined);
  deliveryTails.set(jobId, tail);
  void tail.then(() => {
    if (deliveryTails.get(jobId) === tail) deliveryTails.delete(jobId);
  });
  return run;
}

export function batchWorkInProgress(jobId: string): boolean {
  return runningSet().has(jobId) || keywordSet().has(jobId) || deliveryTails.has(jobId);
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

async function keywordOne(row: JobRow, imageId: string, pipe: Pipeline, credential: PhotoKeyworderCredential | null, dispatch: AbortController): Promise<void> {
  const jobId = row.id;
  const stored = getImageRow(imageId);
  if (!stored?.file_rel || stored.verdict !== "keep") return;
  if (stored.title && stored.keywords_json && JSON.parse(stored.keywords_json).length > 0) return;
  const absolute = absoluteImagePath(stored.file_rel);
  let meta: Parameters<typeof writeStockMetadata>[1];
  try {
    if (stored.pending_keyword_json !== null) {
      meta = JSON.parse(stored.pending_keyword_json);
    } else {
      if (!credential || dispatch.signal.aborted) return;
      meta = await keywordImage({
        jpeg: fs.readFileSync(absolute),
        filename: path.basename(absolute),
        suggestion: readBrief(row).themeEn,
        options: keywordingForJob(row, () => ({ ...DEFAULT_KEYWORDING_OPTIONS, compoundKeywords: readLocalSettings().compoundKeywords })),
      }, { credential, dispatchSignal: dispatch.signal });
      stageImageKeywords(imageId, meta);
    }
  } catch (error) {
    if (error instanceof PhotoKeyworderError && (error.status === 401 || error.status === 403)) {
      if (getJobRow(jobId)?.keyword_status !== "awaiting_connection") {
        dispatch.abort(error);
        updateJob(jobId, { keywordStatus: "awaiting_connection", keywordError: PK_RECONNECT,
          keywordWaitConnection: credential ? keywordConnectionId(credential) : null });
        // A new connection can arrive while a request on the old one is still in flight.
        void resumeReconnectedKeywording().catch((cause) => console.error("resume keywording", cause));
      }
      return;
    }
    if (dispatch.signal.aborted) return;
    logBatch(jobId, "ERROR", `Keywording ${imageId}: ${clientError(error, "Keywording failed")}`);
    if (error instanceof PhotoKeyworderError && (error.status === 402 || error.message === PK_EMPTY)) {
      dispatch.abort(error);
      pipe.creditBlocked = true;
      pipe.lastError = PK_EMPTY;
      updateJob(jobId, { keywordError: PK_EMPTY, keywordCredits: 0 });
      return;
    }
    pipe.lastError = clientError(error, "Keywording failed");
    return;
  }
  try {
    await writeStockMetadata(absolute, meta);
    saveImageKeywords(imageId, meta);
    logBatch(jobId, "INFO", `Keyworded image ${imageId}`);
  } catch (error) {
    pipe.lastError = "Keywords are saved. Check that the JPEG is writable, then resume keywording.";
    logBatch(jobId, "ERROR", `Writing metadata for ${imageId}: ${clientError(error, "JPEG write failed")}`);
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
  try {
    writeKeywordCsv(folder, exportedKeywordsInFolder(folder));
  } catch (error) {
    pipelineFor(jobId).lastError = clientError(error, "Could not write the keyword CSV.");
    logBatch(jobId, "ERROR", pipelineFor(jobId).lastError);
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
    for (const [index, image] of keeps.entries()) {
      if (!keyworded(image)) continue;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel || !folder) continue;
      try {
        if (image.exportPath && fs.existsSync(image.exportPath)) {
          if (!image.agencyReady || !image.upscaleStatus) {
            const agency = image.agencyReady && stored.agency_rel ? stored.agency_rel : stored.file_rel;
            completeImageExport(image.id, image.exportPath, agency, agency === stored.file_rel ? "skipped" : "done");
          }
          continue;
        }
        const dest = publishImageExport(jobId, image.id,
          absoluteImagePath(stored.file_rel),
          index, image.title || "image", folder,
        );
        completeImageExport(image.id, dest, stored.file_rel, "skipped");
      } catch (error) {
        saveImageUpscaleStatus(image.id, "failed");
        pipelineFor(jobId).lastError = clientError(error, "Export failed");
        logBatch(jobId, "ERROR", `Export ${image.id}: ${pipelineFor(jobId).lastError}`);
      }
      await yieldToRequests();
    }
  } else {
    const tasks: UpscaleTask[] = [];
    keeps.forEach((image, index) => {
      if (!keyworded(image)) return;
      const alreadyUpscaled = image.upscaleStatus === "done" && Boolean(image.exportPath && fs.existsSync(image.exportPath));
      if (alreadyUpscaled) return;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel) return;
      tasks.push({
        imageId: image.id,
        source: absoluteImagePath(stored.file_rel),
        requestedRatio: image.requestedRatio,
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
      const result = await upscalePending(jobId, tasks, done, upscaleMode(row.model_id, readMidjourneySettings(row.mj_json).hd));
      if (result.failed > 0) pipelineFor(jobId).lastError = result.lastError;
    }
  }
  writeCsvFromExports(jobId, folder);
  if (pipelineFor(jobId).lastError && getJobRow(jobId)?.keyword_status !== "awaiting_connection") {
    updateJob(jobId, { keywordError: pipelineFor(jobId).lastError });
  }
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
    const delivery = pipelineFor(jobId);
    delivery.lastError = "";
    delivery.creditBlocked = false;
    const keeps = listImages(jobId).filter((image) => image.verdict === "keep");
    const folder = row.output_folder?.trim() || readLocalSettings().outputFolder;
    if (keeps.length === 0) {
      writeCsvFromExports(jobId, folder);
      return;
    }
    const pending = keeps.filter((image) => !keyworded(image));
    if (pending.length > 0) {
      const needsApi = !keyword && pending.some((image) => !image.metadataWritePending);
      const session = needsApi ? await readPhotoKeyworderSession() : null;
      const credential = session?.state === "connected" ? session : null;
      const dispatch = new AbortController();
      if (needsApi && (!credential || (row.keyword_status === "awaiting_connection" && keywordConnectionId(credential) === row.keyword_wait_connection))) {
        dispatch.abort();
        updateJob(jobId, { keywordStatus: "awaiting_connection", keywordError: PK_RECONNECT, pipelineStage: "keyword" });
      } else {
        updateJob(jobId, { keywordStatus: "running", keywordWaitConnection: null, keywordError: null, keywordCredits: null, pipelineStage: "keyword" });
      }
      await mapPool(pending, PK_CONCURRENCY, (image) =>
        keyword ? keyword(jobId, image.id) : keywordOne(row, image.id, delivery, credential, dispatch),
      );
      await settleDelivery(jobId);
    } else {
      updateJob(jobId, { keywordStatus: "done", keywordWaitConnection: null, keywordError: null });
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

/** Queue behind any still-draining requests so their successful responses are already on disk. */
export async function resumeReconnectedKeywording(confirmedLogin = false): Promise<void> {
  const session = await readPhotoKeyworderSession();
  if (session.state !== "connected") return;
  if (confirmedLogin) recognizeLegacyKeywordPauses();
  const id = keywordConnectionId(session);
  for (const jobId of keywordJobsToReconnect(id)) {
    void enqueueDelivery(jobId, async () => {
      const row = getJobRow(jobId);
      if (row?.keyword_status !== "awaiting_connection" || row.keyword_wait_connection === id) return;
      await runDelivery(jobId);
      updateJob(jobId, { pipelineStage: "done" });
    }).catch((error) => logBatch(jobId, "ERROR", clientError(error, "Could not resume keywording.")));
  }
}

/** Keyword, apply the optional upscale, publish the JPEGs and rewrite the CSV. */
export function syncKeptExports(
  jobId: string,
  keyword?: (jobId: string, imageId: string) => Promise<void>,
): Promise<void> {
  return enqueueDelivery(jobId, async () => {
    await runDelivery(jobId, keyword);
    if (getJobRow(jobId)?.status !== "running") updateJob(jobId, { pipelineStage: "done" });
  });
}

export async function finishStoppedJob(jobId: string): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;
  if (!row.lab_sample) rejectPendingImages(jobId, STOPPED_QA_REASON);
  const stopped = { status: "stopped" as const, error: USER_STOP_MESSAGE };
  if (!row.cull_saved_only && !manualCull(row) && row.kept_count > 0) {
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
  if (existing.lab_sample) throw new Error("Use the laboratory to compare this sample.");
  const previous = getImageRow(imageId);
  if (previous?.job_id !== jobId) return null;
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
    latest.status === "done" && previous.verdict !== "error" &&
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
  const completed = images.filter(keyworded).length;
  if (completed === images.length) {
    updateJob(jobId, { keywordStatus: "done", keywordWaitConnection: null, keywordError: null });
    return;
  }
  if (getJobRow(jobId)?.keyword_status === "awaiting_connection" &&
      images.some((image) => !image.metadataWritePending && !keyworded(image))) return;
  updateJob(jobId, {
    keywordStatus: completed > 0 ? "partial" : "failed",
    keywordWaitConnection: null,
    keywordError: pipe?.creditBlocked ? PK_EMPTY : pipe?.lastError || "Keywording is incomplete.",
    keywordCredits: pipe?.creditBlocked ? 0 : undefined,
  });
}

/** The scene sentence of a slot, for the "already used" list. Older plans only have the full prompt. */
function planScene(slot: PlannedPrompt): string {
  if (slot.scene?.trim()) return slot.scene.trim();
  return slot.prompt.replace(/^(?:Commercial photograph|2D flat vector digital illustration, crisp outlines|3D stylized studio render, modeled geometry)\.\s*/i, "").split(".")[0]?.trim().slice(0, 220) ?? "";
}

async function extendPlan(row: JobRow, signal: AbortSignal): Promise<boolean> {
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
    background: parseBackground(row.background, "scene"),
  });
  let scenes: string[] = [];
  try {
    scenes = await planThemeScenes({
      brief,
      count,
      variety,
      creative,
      signal,
      avoid: plan.map(planScene),
    });
  } catch (error) {
    signal.throwIfAborted();
    if (isOpenRouterCreditError(error)) throw error;
  }
  signal.throwIfAborted();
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
  const images = listImages(jobId);
  logBatch(jobId, "INFO", `Generation finished: kept=${images.filter((image) => image.verdict === "keep").length}; rejected=${images.filter((image) => image.verdict === "reject").length}; unjudged=${images.filter((image) => image.verdict === "error" && image.verdictSource === "qa").length}; culling=${row?.culling_mode}`);
  const stopped = status === "stopped" || jobStopped(jobId);
  if (row && !stopped && row.kept_count < row.target_count) {
    updateJob(jobId, {
      status: "failed", pipelineStage: "generate",
      error: `Generation ended before the target was reached: ${row.kept_count}/${row.target_count} images kept after ${row.attempt_count}/${row.safety_cap} generated images.`,
    });
    return;
  }
  if (row && manualCull(row)) {
    updateJob(jobId, {
      status: stopped ? "stopped" : "done",
      error: stopped ? USER_STOP_MESSAGE : null,
      pipelineStage: "generate",
    });
    return;
  }
  await deliverBatch(jobId);
  if (stopped || jobStopped(jobId)) {
    updateJob(jobId, { status: "stopped", error: USER_STOP_MESSAGE, pipelineStage: "done" });
    return;
  }
  updateJob(jobId, { status: "done", error: null, pipelineStage: "done" });
}

function pauseForCredits(jobId: string): void {
  if (getJobRow(jobId)?.lab_sample) {
    updateJob(jobId, { status: "stopped", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
    return;
  }
  updateJob(jobId, { status: "paused", error: OPENROUTER_CREDIT_MESSAGE, pipelineStage: "generate" });
  rejectPendingImages(jobId, OPENROUTER_CREDIT_MESSAGE);
}

function finishSavedCulling(jobId: string, error?: string): void {
  const status = getJobRow(jobId)?.cull_return_status === "done" ? "done" : "stopped";
  updateJob(jobId, { status, error: error ?? null, pipelineStage: "done" });
  logBatch(jobId, error ? "WARN" : "INFO", error ?? "Finished culling saved images.");
}

export async function resumeBatch(jobId: string, judgeSaved = false): Promise<{ status: number; error?: string }> {
  const row = getJobRow(jobId);
  if (!row) return { status: 404, error: "Batch not found." };
  const creditPaused = isCreditPaused(row);
  if (judgeSaved ? !canJudgeSaved(row) : !creditPaused && !canResumeStopped(row)) {
    return { status: 409, error: judgeSaved ? "Stop the batch before judging saved images." : "This batch cannot be resumed." };
  }
  if (judgeSaved && !hasSavedCullingCandidates(jobId)) return { status: 409, error: "There are no saved images waiting for a verdict." };
  const resuming = globalRun.__lottoResuming ??= new Set();
  const busy = { status: 409, error: "The batch is finishing its current work. Try again in a moment." };
  if (resuming.has(jobId) || batchWorkInProgress(jobId)) return busy;
  resuming.add(jobId);
  try {
    if (!openRouterConfigured()) return { status: 400, error: "Add your OpenRouter key in Connections before resuming." };
    const rejection = await openRouterKeyRejection(true);
    if (rejection) return { status: 409, error: rejection };
    const cullOnly = judgeSaved || (creditPaused && row.cull_saved_only === 1);
    if (!cullOnly && isMidjourneyModel(row.model_id) && (row.kept_count < row.target_count || listPendingMidjourneyJobs(jobId).length > 0)) {
      const link = await refreshMidjourneyLink(0);
      if (link.verificationRequired) return { status: 409, error: MJ_VERIFICATION_REQUIRED };
      if (link.verificationPending) return { status: 409, error: MJ_VERIFICATION_PENDING };
      if (!providerForModel(row.model_id)?.configured()) {
        return { status: 409, error: "Connect Midjourney, then resume this batch." };
      }
    }
    if (batchWorkInProgress(jobId)) return busy;
    if (!restartBatch(jobId, judgeSaved)) return { status: 409, error: "This batch cannot be resumed." };
    kickJob(jobId);
    return { status: 202 };
  } finally {
    resuming.delete(jobId);
  }
}

export function kickJob(jobId: string): void {
  const running = runningSet();
  if (running.has(jobId)) return;
  running.add(jobId);
  const work = { generation: new AbortController(), qa: new AbortController() };
  controllers.set(jobId, work);
  void runJob(jobId, work.generation, work.qa).catch(async (error) => {
    if (jobStopped(jobId)) await finishStoppedJob(jobId);
    else if (isOpenRouterCreditError(error)) pauseForCredits(jobId);
    else updateJob(jobId, { status: "failed", error: clientError(error, "Batch could not continue.") });
  }).finally(() => {
    controllers.delete(jobId);
    running.delete(jobId);
    void reconcileQaCosts("batch", jobId).then((costs) => {
      if (costs.requestCount) logBatch(jobId, costs.complete ? "INFO" : "WARN",
        `Culling cost: USD ${costs.confirmedUsd.toFixed(6)} confirmed; requests=${costs.requestCount}; unresolved=${costs.unresolvedRequests}; ${costs.complete ? "final total" : "partial subtotal, missing charges are unknown"}.`);
    }).catch(() => logBatch(jobId, "WARN", "Culling billing information is temporarily unavailable."));
  });
}

export function resumeInterruptedJobs(): void {
  try {
    for (const id of listRunningJobIds()) {
      const row = getJobRow(id);
      if (!row) continue;
      if (row.lab_sample) {
        updateJob(id, { status: "stopped", error: "Sample generation interrupted by restart; paid jobs have not been resubmitted." });
        continue;
      }
      if (row.pipeline_stage === "keyword" || row.pipeline_stage === "export" ||
          (row.status === "running" && row.pipeline_stage === "done")) {
        void enqueueDelivery(id, async () => {
          await runDelivery(id);
          updateJob(id, { pipelineStage: "done", status: getJobRow(id)?.status === "running" ? "done" : undefined });
        }).catch((error) => logBatch(id, "ERROR", clientError(error, "Could not finish delivery.")));
      } else if (row.status === "running") kickJob(id);
      else if (row.keyword_status === "running") {
        void keywordKeptImages(id);
      }
    }
    void resumeReconnectedKeywording().catch((error) => console.error("resume keywording", error));
  } catch (error) {
    console.error("resume jobs", error);
  }
}

/** Fresh scenes are written inside the job so Start Batch can open at once. */
async function primeCreativeScenes(row: JobRow, signal: AbortSignal): Promise<void> {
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
    background: parseBackground(row.background, "scene"),
  });
  const scenes = await planThemeScenes({
    brief,
    count,
    variety,
    creative,
    signal,
    // The opening plan is a local placeholder that is replaced here, so it is not "already used".
    avoid: [],
  });
  signal.throwIfAborted();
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

async function runJob(jobId: string, genAbort: AbortController, qaAbort: AbortController): Promise<void> {
  const opening = getJobRow(jobId);
  if (!opening || opening.status !== "running") return;
  const cullOnly = opening.cull_saved_only === 1;
  if (opening.lab_sample && !labEnabled()) {
    updateJob(jobId, { status: "stopped", error: "This older test sample is read-only in the client version." });
    return;
  }
  if (jobStopped(jobId)) {
    await finishStoppedJob(jobId);
    return;
  }
  try {
    if (!cullOnly && opening.attempt_count === 0 && listPendingMidjourneyJobs(jobId).length === 0) await primeCreativeScenes(opening, genAbort.signal);
  } catch (error) {
    if (jobStopped(jobId)) { await finishStoppedJob(jobId); return; }
    if (isOpenRouterCreditError(error)) {
      pauseForCredits(jobId);
      return;
    }
  }

  genAbort.signal.throwIfAborted();
  const ready = getJobRow(jobId);
  if (!ready || ready.status !== "running") return;
  if (ready.simulation) {
    updateJob(jobId, { status: "failed", error: "This batch cannot continue." });
    return;
  }
  if (!cullOnly && isMidjourneyModel(ready.model_id)) await refreshMidjourneyConnection(0, genAbort.signal);
  const provider = providerForModel(ready.model_id);
  if (!cullOnly && (!provider || (!isMidjourneyModel(ready.model_id) && !provider.configured()))) {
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
  if (jobStopped(jobId)) { await finishStoppedJob(jobId); return; }
  if ((cullOnly || !manualCull(ready)) && !openRouterConfigured()) {
    updateJob(jobId, {
      status: "failed",
      error: "The OpenRouter API key is missing, so culling cannot run.",
    });
    return;
  }

  if (isMidjourneyModel(ready.model_id)) {
    await runMidjourneyBatch(jobId, generationProvider, genAbort, qaAbort);
    return;
  }

  let consecutiveErrors = 0;
  let extensions = 0;
  let creditStop = false;
  let qaStop = false;
  let consecutiveQaFailures = 0;
  let lastError = "";
  let generationFailure: string | null = null;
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
    background: parseBackground(row.background, "scene"),
  });

  function startQa(imageId: string, source: Buffer | (() => Promise<Buffer>), row: JobRow, scene: string, background?: Background): void {
    inFlightQa += 1;
    void (async () => {
      await acquire(qaGate);
      try {
        if (creditStop || qaStop || qaAbort.signal.aborted || jobStopped(jobId)) return;
        const jpeg = typeof source === "function" ? await source() : source;
        const review = await inspectImage(jobId, imageId, jpeg, readBrief(row), { ...creativeOf(row), background: background ?? parseBackground(row.background, "scene") }, scene, qaAbort.signal);
        if (qaAbort.signal.aborted || jobStopped(jobId)) return;
        const kept = settlePendingVerdict(imageId, {
          verdict: review.verdict,
          reason: review.verdict === "keep" ? "No problem found." : redactSecrets(review.reason),
          cullDefects: review.verdict === "reject" ? review.defects : [],
        });
        consecutiveQaFailures = 0;
        if (kept) consecutiveErrors = 0;
        if (review.verdict === "reject") removeGeneratedPreview(imageId);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        if (isOpenRouterCreditError(error)) {
          creditStop = true;
          lastError = OPENROUTER_CREDIT_MESSAGE;
          return;
        }
        settlePendingVerdict(imageId, {
          verdict: "error",
          reason: clientError(error, QA_ERROR_REASON),
          verdictSource: "qa",
        });
        lastError = clientError(error, QA_ERROR_REASON);
        if (lastError !== QA_DOUBT_REASON) consecutiveQaFailures += 1;
        if (consecutiveQaFailures >= 3) qaStop = true;
      } finally {
        release(qaGate);
        inFlightQa -= 1;
        notify();
      }
    })();
  }

  const savedPending = listImages(jobId).filter((image) => image.verdict === "pending");
  let savedCursor = 0;
  let checkingSaved = savedPending.length > 0;
  const savedPlan = readPlan(ready);
  function startSaved(image: (typeof savedPending)[number], row: JobRow) {
    const stored = getImageRow(image.id);
    if (!stored?.file_rel) {
      settlePendingVerdict(image.id, {
        verdict: "error",
        reason: "Generation failed",
        verdictSource: "generation",
      });
      return;
    }
    try {
      const file = absoluteImagePath(stored.file_rel);
      startQa(image.id, () => fs.promises.readFile(file), row, image.prompt, savedPlan.find((slot) => slot.index === image.slotIndex)?.background);
    } catch (error) {
      settlePendingVerdict(image.id, {
        verdict: "error",
        reason: clientError(error, "Generation failed"),
        verdictSource: "generation",
      });
    }
  }

  function startGen(slot: PlannedPrompt): void {
    if (!generationProvider) return;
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
          quality: model?.quality,
          longSide: imageLongSide(row.long_side),
          signal: genAbort.signal,
        });
        if (attempt.error === OPENROUTER_CREDIT_MESSAGE) {
          creditStop = true;
          lastError = OPENROUTER_CREDIT_MESSAGE;
          return;
        }
        if (attempt.error === "aborted" || (!attempt.relative && (genAbort.signal.aborted || jobStopped(jobId)))) return;
        if (attempt.error || !attempt.jpeg || !attempt.relative) {
          consecutiveErrors += 1;
          lastError = attempt.error ?? "Generation failed";
          if (attempt.stopGeneration) generationFailure ??= lastError;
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
            previewPath: attempt.previewPath,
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
          previewPath: attempt.previewPath,
          verdict: "pending",
          verdictSource: "pending",
          reason: JUDGING_REASON,
          cullDefects: [],
        });
        if (jobStopped(jobId) || qaAbort.signal.aborted) {
          settlePendingVerdict(attempt.id, {
            verdict: "error",
            verdictSource: "qa",
            reason: STOPPED_QA_REASON,
          });
          return;
        }
        startQa(attempt.id, attempt.jpeg, row, slot.prompt, slot.background);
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
    if (qaStop || creditStop || generationFailure || jobStopped(jobId)) return;
    if (checkingSaved) {
      const current = getJobRow(jobId);
      if (!current || current.status !== "running") return;
      const slots = cullOnly ? QA_CONCURRENCY : Math.min(QA_CONCURRENCY, current.target_count - current.kept_count);
      while (savedCursor < savedPending.length && inFlightQa < slots) startSaved(savedPending[savedCursor++], current);
      if (inFlightQa > 0) return;
      if (savedCursor < savedPending.length) {
        rejectPendingImages(jobId, "The keep target was reached before this image was judged.");
      }
      checkingSaved = false;
    }
    if (cullOnly) return;
    while (!creditStop && !qaStop && !jobStopped(jobId) && consecutiveErrors < 3) {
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
    while (!creditStop && !qaStop && !generationFailure && !jobStopped(jobId)) {
      const fresh = getJobRow(jobId);
      if (!fresh || fresh.status !== "running") break;
      if (consecutiveErrors >= 3 && inFlightGen === 0 && inFlightQa === 0) break;
      launch();
      const needMore =
        !cullOnly && fresh.kept_count + inFlightGen + inFlightQa < fresh.target_count &&
        fresh.attempt_count + inFlightGen < fresh.safety_cap;
      if (inFlightGen === 0 && inFlightQa === 0 && !needMore) break;
      if (inFlightGen === 0 && inFlightQa === 0 && needMore) {
        let extended = false;
        try {
          extended = extensions < 40 && (await extendPlan(fresh, genAbort.signal));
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
    // After credit exhaustion collect in-flight results before exposing Resume.
    while (inFlightGen > 0 || inFlightQa > 0) {
      if (!creditStop && !jobStopped(jobId)) launch();
      if (inFlightGen === 0 && inFlightQa === 0) break;
      await waitTurn();
    }
  } finally {
    if (jobWake.get(jobId) === notify) jobWake.delete(jobId);
  }

  if (jobStopped(jobId)) {
    await Promise.allSettled([...generations]);
    await finishStoppedJob(jobId);
    return;
  }
  if (creditStop) {
    pauseForCredits(jobId);
    return;
  }
  if (qaStop) rejectPendingImages(jobId, lastError || QA_ERROR_REASON);
  if (cullOnly) {
    finishSavedCulling(jobId, qaStop ? lastError : undefined);
    return;
  }
  const finished = getJobRow(jobId);
  if (generationFailure && finished && finished.kept_count < finished.target_count) {
    updateJob(jobId, { status: "stopped", error: generationFailure, pipelineStage: "generate" });
    return;
  }
  if ((qaStop || consecutiveErrors >= 3) && finished && finished.kept_count < finished.target_count) {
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
  previewPath?: string | null;
  stopGeneration?: boolean;
};

async function persistGenerated(input: {
  jobId: string;
  imageId?: string;
  raw: Buffer;
  requestedRatio: string;
  longSide: number;
}): Promise<StoredImage> {
  const imageId = input.imageId ?? crypto.randomUUID();
  try {
    const fitted = await fitToRatio(input.raw, input.requestedRatio, input.longSide);
    const relative = path.join("jobs", input.jobId, `${imageId}.jpg`);
    const absolute = absoluteImagePath(relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absoluteImagePath(engineFileRel(relative)), await engineJpeg(input.raw));
    fs.writeFileSync(absolute, fitted.jpeg);
    let previewPath: string | null = null;
    const folder = getJobRow(input.jobId)?.output_folder;
    if (folder) {
      try {
        previewPath = publishPreview(absolute, folder, input.jobId, imageId);
      } catch (error) {
        logBatch(input.jobId, "WARN", `Preview ${imageId}: ${clientError(error, "Could not save native preview")}`);
      }
    }
    return { id: imageId, error: null, relative, jpeg: fitted.jpeg, cropped: fitted.cropped, previewPath };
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
  provider: ImageProvider | null,
  genAbort: AbortController,
  qaAbort: AbortController,
): Promise<void> {
  const initial = getJobRow(jobId);
  if (!initial) return;
  const opening: JobRow = initial;
  const settings = readMidjourneySettings(opening.mj_json);
  const cullOnly = opening.cull_saved_only === 1;
  const manual = manualCull(opening) && !cullOnly;
  const maxKeep = manual ? MJ_IMAGES_PER_JOB : settings.maxKeep;
  const qaGate = makeGate(QA_CONCURRENCY);
  const reserved = new Set<number>();
  const details = new Map<string, { reason: string; cullDefects: CullDefect[]; qaError?: boolean }>();
  let failures = 0;
  let consecutiveQaFailures = 0;
  let qaUnavailable = false;
  let creditStop = false;

  const stopped = () => jobStopped(jobId) || genAbort.signal.aborted;
  const creative = {
    visualStyle: opening.visual_style,
    lighting: opening.lighting,
    framing: opening.framing,
    people: opening.people,
    copySpace: opening.copy_space,
    background: parseBackground(opening.background, "scene"),
  };

  function pickSlot(row: JobRow): PlannedPrompt | null {
    return selectGenerationSlots({
      plan: readPlan(row),
      images: listImages(jobId),
      width: 1,
      reserved: [...reserved],
    })[0] ?? null;
  }

  function settleSeries(images: SeriesImage[], chosen: string[]): void {
    const chosenSet = new Set(chosen);
    for (const image of images) {
      const detail = details.get(image.id);
      details.delete(image.id);
      if (!detail) continue;
      if (detail.qaError) {
        settlePendingVerdict(image.id, { verdict: "error", verdictSource: "qa", reason: detail.reason });
      } else if (chosenSet.has(image.id)) {
        settlePendingVerdict(image.id, {
          verdict: "keep",
          reason: manual ? "Manual review" : "No problem found.",
          verdictSource: manual ? "generation" : "qa",
        });
      } else {
        const similar = chosen.some((id) => image.similarTo?.includes(id));
        const reason = image.defect ? detail.reason : chosen.length === 0 ? SERIES_TARGET_REASON : similar ? SERIES_SIMILAR_REASON : SERIES_RANK_REASON;
        settlePendingVerdict(image.id, { verdict: "reject", reason, cullDefects: detail.cullDefects });
        removeGeneratedPreview(image.id);
      }
    }
  }

  async function judgeSeries(ids: string[], slot?: PlannedPrompt): Promise<SeriesImage[]> {
    const inspected = await Promise.all(ids.map(async (id) => {
      const image = getImageRow(id);
      const inspection = { id, defect: true, score: 0, visualGroup: "", jpeg: null as Buffer | null };
      if (!image || image.verdict !== "pending") return inspection;
      await acquire(qaGate);
      try {
        if (creditStop || stopped() || qaAbort.signal.aborted) return inspection;
        if (!image.file_rel) throw new Error("The saved image is missing.");
        inspection.jpeg = fs.readFileSync(absoluteImagePath(image.file_rel));
        if (manual) {
          details.set(id, { reason: "Manual review", cullDefects: [] });
          return { ...inspection, defect: false, score: 100 };
        }
        const review = image.mj_review_json
          ? JSON.parse(image.mj_review_json) as ReviewResult
          : await inspectImage(jobId, id, inspection.jpeg, readBrief(opening),
            { ...creative, background: slot?.background ?? creative.background }, image.prompt, qaAbort.signal);
        if (!image.mj_review_json) saveMidjourneyReview(id, review);
        consecutiveQaFailures = 0;
        const defect = review.verdict === "reject";
        details.set(id, { reason: defect ? review.reason : "No problem found.", cullDefects: defect ? review.defects : [] });
        return { ...inspection, defect, score: review.score ?? 0, visualGroup: review.visualGroup ?? "" };
      } catch (error) {
        if (isOpenRouterCreditError(error)) creditStop = true;
        else if (!(error instanceof Error && error.name === "AbortError")) {
          const reason = clientError(error, QA_ERROR_REASON);
          details.set(id, { reason, cullDefects: [], qaError: true });
          if (reason !== QA_DOUBT_REASON && ++consecutiveQaFailures >= 3) qaUnavailable = true;
        }
        return inspection;
      } finally {
        release(qaGate);
      }
    }));
    if (creditStop || stopped()) return [];
    if (opening.lab_sample) return inspected.map(({ id, defect, score }) => ({ id, defect, score }));
    const prints = await Promise.all(inspected.map((image) => image.jpeg ? visualPrint(image.jpeg).catch(() => null) : null));
    const links = linkSimilar(ids, (left, right) => {
      const a = inspected[left];
      const b = inspected[right];
      if (a.defect || b.defect) return false;
      const leftPrint = prints[left];
      const rightPrint = prints[right];
      return Boolean(a.visualGroup && a.visualGroup === b.visualGroup) ||
        Boolean(leftPrint && rightPrint && visualSimilarity(leftPrint, rightPrint) >= SIMILAR_THRESHOLD);
    });
    return inspected.map(({ id, defect, score }, index) => ({ id, defect, score, similarTo: links[index] ?? [] }));
  }

  async function downloadSeries(slot: PlannedPrompt, recoveryId?: string) {
    if (!provider?.generateSeries) throw new Error("Midjourney generation is unavailable.");
    let remoteId = recoveryId;
    const aspect = explicitAspectRatio(slot.requestedRatio);
    setGenerationActivity(jobId, "waiting");
    const buffers = await provider.generateSeries({
      modelId: opening.model_id,
      prompt: accompanyMidjourneyPrompt(slot.prompt, settings, aspect),
      aspectRatio: aspect,
      signal: genAbort.signal,
      midjourneyMode: midjourneySubmitMode(settings.speed),
      midjourneyJobId: recoveryId,
      onSubmitted: (id) => { remoteId = id; rememberMidjourneyJob(jobId, slot.index, id); },
      onDiagnostic: (level, message) => logBatch(jobId, level, message),
      onProgress: (activity) => setGenerationActivity(jobId, activity),
    });
    if (!buffers || buffers.length !== MJ_IMAGES_PER_JOB) {
      const message = "Midjourney did not return four images.";
      throw remoteId ? new MidjourneyJobError(remoteId, "download", message) : new Error(message);
    }
    const ids: string[] = [];
    let storageError: string | undefined;
    for (const [index, raw] of buffers.entries()) {
      // Stable IDs let partial downloads resume without inserting or counting the same image twice.
      const imageId = remoteId ? `${jobId}-${remoteId}-${index}` : undefined;
      if (imageId && getImageRow(imageId)) { ids.push(imageId); continue; }
      const saved = await persistGenerated({ jobId, imageId, raw, requestedRatio: slot.requestedRatio, longSide: imageLongSide(opening.long_side) });
      if (saved.error || !saved.jpeg || !saved.relative) {
        const message = saved.error ?? "Invalid image file";
        storageError = remoteId ? new MidjourneyJobError(remoteId, "storage", message).message : `Midjourney image could not be saved: ${message}`;
        insertImage({ id: saved.id, jobId, slotIndex: slot.index, prompt: slot.prompt, style: slot.style,
          requestedRatio: slot.requestedRatio, generateRatio: slot.generateRatio, cropped: false, fileRel: null,
          verdict: "error", verdictSource: "generation", reason: storageError });
      } else {
        insertImage({ id: saved.id, jobId, slotIndex: slot.index, prompt: slot.prompt, style: slot.style,
          requestedRatio: slot.requestedRatio, generateRatio: slot.generateRatio, cropped: saved.cropped, fileRel: saved.relative,
          previewPath: saved.previewPath, verdict: "pending", verdictSource: "pending", reason: manual ? "Manual review" : JUDGING_REASON });
        logBatch(jobId, "INFO", `MJ image ${saved.id} stored locally (${saved.jpeg.length} bytes).`);
      }
      ids.push(saved.id);
    }
    if (remoteId) finishMidjourneyDownload(jobId, slot.index);
    return { ids, storageError };
  }

  async function recoverSeries(): Promise<string | undefined> {
    const accepted = cullOnly ? [] : listPendingMidjourneyJobs(jobId);
    const acceptedSlots = new Set(accepted.map((job) => job.slot_index));
    const groups = new Map<number, string[]>();
    const plan = readPlan(opening);
    for (const image of listImages(jobId)) {
      if (image.verdict !== "pending" || acceptedSlots.has(image.slotIndex)) continue;
      const ids = groups.get(image.slotIndex) ?? [];
      ids.push(image.id);
      groups.set(image.slotIndex, ids);
    }
    const settleRecovered = async (ids: string[], index: number, slot?: PlannedPrompt) => {
      const images = await judgeSeries(ids, slot);
      if (creditStop || stopped()) return;
      const kept = listImages(jobId).filter((image) => image.slotIndex === index && image.verdict === "keep").length;
      const remaining = opening.target_count - (getJobRow(jobId)?.kept_count ?? opening.kept_count);
      const error = images.map((image) => details.get(image.id)).find((detail) => detail?.qaError)?.reason;
      const chosen = cullOnly ? images.filter(image => !image.defect).map(image => image.id)
        : selectSeriesKeeps(images, maxKeep - kept, remaining);
      settleSeries(images, chosen);
      return error;
    };
    let reviewError: string | undefined;
    for (const [index, ids] of groups) {
      const error = await settleRecovered(ids, index, plan.find((slot) => slot.index === index));
      if (creditStop || stopped() || (qaUnavailable && error)) return error;
      reviewError ||= error;
    }
    for (const job of accepted) {
      if (stopped()) return;
      const slot = plan.find((entry) => entry.index === job.slot_index);
      if (!slot) return `Could not recover the prompt for Midjourney job ${job.remote_id}.`;
      const saved = await downloadSeries(slot, job.remote_id);
      const error = await settleRecovered(saved.ids, slot.index, slot);
      if (creditStop || stopped() || saved.storageError || (qaUnavailable && error)) return saved.storageError || error;
    }
    return cullOnly || qaUnavailable ? reviewError : undefined;
  }

  let recoveryError: string | undefined;
  try {
    recoveryError = await recoverSeries();
  } catch (error) {
    if (!stopped()) recoveryError = clientError(error, "Could not recover the Midjourney job.");
  }
  if (stopped()) { await finishStoppedJob(jobId); return; }
  if (creditStop) { pauseForCredits(jobId); return; }
  if (cullOnly) {
    if (recoveryError) rejectPendingImages(jobId, recoveryError);
    finishSavedCulling(jobId, recoveryError);
    return;
  }
  if (recoveryError) {
    rejectPendingImages(jobId, recoveryError);
    updateJob(jobId, { status: "failed", error: recoveryError, pipelineStage: "generate" });
    return;
  }

  const recovered = getJobRow(jobId) ?? opening;
  const outcome = await driveMidjourneyJobs({
    targetCount: recovered.target_count,
    safetyCap: recovered.safety_cap,
    jobCap: clampMidjourneyJobs(recovered.generation_lanes),
    maxKeep,
    initialKept: recovered.kept_count,
    initialAttempts: recovered.attempt_count,
    stopped: () => stopped() || creditStop,
    onSettled: settleSeries,
    nextSeries: async () => {
      if (stopped() || creditStop) return { kind: "stop" };
      const row = getJobRow(jobId);
      if (!row || row.status !== "running") return { kind: "stop" };
      let slot = pickSlot(row);
      try {
        if (!slot) {
          if (!(await extendPlan(row, genAbort.signal))) return null;
          if (stopped() || creditStop) return { kind: "stop" };
          slot = pickSlot(getJobRow(jobId) ?? row);
          if (!slot) return null;
        }
        reserved.add(slot.index);
        const saved = await downloadSeries(slot);
        if (stopped() || creditStop) return { kind: "stop" };
        const images = await judgeSeries(saved.ids, slot);
        if (creditStop) return { kind: "stop", error: OPENROUTER_CREDIT_MESSAGE };
        if (stopped()) return { kind: "stop" };
        failures = 0;
        const failedReview = images.map((image) => details.get(image.id)).find((detail) => detail?.qaError);
        return { kind: "images", images, error: saved.storageError || (qaUnavailable ? failedReview?.reason || QA_ERROR_REASON : undefined) };
      } catch (error) {
        if (isMidjourneySessionError(error)) throw error;
        if (stopped()) return { kind: "stop" };
        if (isOpenRouterCreditError(error)) {
          creditStop = true;
          return { kind: "stop", error: OPENROUTER_CREDIT_MESSAGE };
        }
        const message = clientError(error, "Midjourney generation failed");
        const slotIndex = slot?.index;
        if (isMidjourneyJobError(error) || listPendingMidjourneyJobs(jobId).some((job) => job.slot_index === slotIndex)) {
          setGenerationActivity(jobId, "unavailable");
          logBatch(jobId, "ERROR", message);
          return { kind: "stop", error: message };
        }
        failures += 1;
        return failures >= 3 ? { kind: "stop", error: message } : { kind: "again" };
      } finally {
        if (slot) reserved.delete(slot.index);
      }
    },
  });

  if (stopped()) { await finishStoppedJob(jobId); return; }
  if (creditStop || outcome.error === OPENROUTER_CREDIT_MESSAGE) { pauseForCredits(jobId); return; }
  const finished = getJobRow(jobId);
  if (outcome.error && (outcome.error === MJ_SESSION_EXPIRED || outcome.error === MJ_NOT_CONNECTED ||
    outcome.error === MJ_VERIFICATION_REQUIRED || (finished && finished.kept_count < finished.target_count))) {
    rejectPendingImages(jobId, outcome.error);
    updateJob(jobId, { status: "failed", error: outcome.error, pipelineStage: "generate" });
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
  quality: string | undefined;
  longSide: number;
  signal?: AbortSignal;
}): Promise<StoredImage> {
  try {
    const raw = await input.provider.generate({
      modelId: input.modelId,
      prompt: input.prompt,
      aspectRatio: input.aspectRatio,
      quality: input.quality,
      signal: input.signal,
    });
    input.signal?.throwIfAborted();
    const saved = await persistGenerated({
      jobId: input.jobId,
      raw,
      requestedRatio: input.requestedRatio,
      longSide: input.longSide,
    });
    if (saved.error && input.provider.id === "openrouter") {
      logBatch(input.jobId, "ERROR", saved.error);
      return { ...saved, error: "OpenRouter returned an image, but Genesis could not read or save it. Check the diagnostics and your OpenRouter activity before resuming.", stopGeneration: true };
    }
    return saved;
  } catch (error) {
    if (input.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      return { id: crypto.randomUUID(), error: "aborted", relative: null, jpeg: null, cropped: false };
    }
    return {
      id: crypto.randomUUID(),
      error: clientError(error, "Generation failed"),
      stopGeneration: error instanceof OpenRouterImageError,
      relative: null,
      jpeg: null,
      cropped: false,
    };
  }
}

type UpscaleTask = {
  imageId: string;
  source: string;
  requestedRatio: string;
  meta: PhotoKeyworderMetadata;
  agencyRel: string;
  exportIndex: number;
  serialRetry: boolean;
};

async function upscalePending(
  jobId: string,
  tasks: UpscaleTask[],
  alreadyDone: number,
  mode: UpscaleMode,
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
            await upscaleToAgency(task.source, absoluteImagePath(task.agencyRel), task.meta, mode, task.requestedRatio);
            const dest = publishImageExport(jobId, task.imageId,
              absoluteImagePath(task.agencyRel), task.exportIndex, task.meta.title,
              getJobRow(jobId)?.output_folder || readLocalSettings().outputFolder);
            completeImageExport(task.imageId, dest, task.agencyRel, "done");
            ok += 1;
            done += 1;
            beginUpscale(jobId, done, total);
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
          saveImageUpscaleStatus(result.task.imageId, "failed");
          logBatch(jobId, "ERROR", `Upscale ${result.task.imageId}: ${message}`);
          continue;
        }
        if (isGpuMemoryFailure(message) && !result.task.serialRetry && lanes > 1) {
          logBatch(jobId, "WARN", `Upscale ${result.task.imageId}: GPU memory exhausted; retrying serially.`);
          lanes = nextUpscaleLanes(lanes, true);
          retry.push({ ...result.task, serialRetry: true });
          continue;
        }
        failed += 1;
        lastError = message;
        saveImageUpscaleStatus(result.task.imageId, "failed");
        logBatch(jobId, "ERROR", `Upscale ${result.task.imageId}: ${message}`);
      }
      if (vulkan) {
        failed += retry.length + queue.length;
        for (const task of [...retry, ...queue]) saveImageUpscaleStatus(task.imageId, "failed");
        break;
      }
      if (retry.length > 0) queue.unshift(...retry);
    }
  } finally {
    endUpscale(jobId);
  }
  return { ok, failed, lastError };
}

/** Enable AI upscale and export the pending kept files. */
export async function upscaleKeptNow(jobId: string): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;
  if (row.lab_sample) throw new Error("Laboratory samples preserve native pixels and cannot be upscaled.");
  setJobUpscaleEnabled(jobId, true);
  if (row.status === "running" && (row.pipeline_stage === "generate" || row.pipeline_stage === "keyword")) return;
  updateJob(jobId, { pipelineStage: "export" });
  await deliverBatch(jobId);
  updateJob(jobId, { pipelineStage: "done" });
}

export async function keywordKeptImages(jobId: string): Promise<void> {
  const locks = keywordSet();
  if (locks.has(jobId)) return;
  locks.add(jobId);
  try {
    const row = getJobRow(jobId);
    if (!row) return;
    if (row.lab_sample) throw new Error("Laboratory samples cannot be sent to PhotoKeyworder.");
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
    updateJob(jobId, { pipelineStage: "done" });
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
