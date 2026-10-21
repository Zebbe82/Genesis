import fs from "node:fs";
import path from "node:path";
import { engineFileRel, engineJpeg, fitToRatio } from "./crop";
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
import { distinctPrompts } from "./planner";
import { providerForModel } from "./providers";
import { reviewImage } from "./qa";
import { redactSecrets } from "./redact";
import { clampLongSide, explicitAspectRatio } from "./ratios";
import { readLocalSettings, agencyExportName, publishAgencyJpeg } from "./settings";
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
export const GENERATION_LANE_CHOICES = [1, 2, 4] as const;

/** Two Nomos8k upscales. Never three. Drops to one after a GPU memory failure. */
export const UPSCALE_LANES = 2;

/** A prompt is abandoned after this many culling rejects. */
export const PROMPT_REJECT_LIMIT = 2;

/** Prompts that already produced a keep. */
export function conceptCursor(keptSlotIndexes: readonly number[]): number {
  return new Set(keptSlotIndexes.filter((index) => Number.isInteger(index))).size;
}

export function clampGenerationLanes(value: number): 1 | 2 | 4 {
  if (value === 1 || value === 4) return value;
  return 2;
}

/** Never more than the chosen lanes, the images still needed, or the safety room. */
export function generationWidth(input: {
  lanes: number;
  attemptCount: number;
  safetyCap: number;
  remainingNeeded: number;
}): number {
  const lanes = clampGenerationLanes(input.lanes);
  if (!Number.isFinite(input.attemptCount) || !Number.isFinite(input.safetyCap)) return 0;
  const room = input.safetyCap - input.attemptCount;
  const needed = Math.floor(input.remainingNeeded);
  if (room < 1 || needed < 1) return 0;
  return Math.min(lanes, room, needed);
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

async function finishCulling(row: JobRow): Promise<void> {
  updateJob(row.id, { status: "done" });
  await keywordKeptImages(row.id);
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

async function runJob(jobId: string): Promise<void> {
  let consecutiveErrors = 0;

  while (true) {
    const row = getJobRow(jobId);
    if (!row || row.status !== "running") return;
    if (row.simulation) {
      updateJob(jobId, {
        status: "failed",
        error: "This batch cannot continue.",
      });
      return;
    }
    if (row.kept_count >= row.target_count || row.attempt_count >= row.safety_cap) {
      await finishCulling(row);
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
      await finishCulling(row);
      return;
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
    if (!openRouterConfigured()) {
      updateJob(jobId, {
        status: "failed",
        error: "The OpenRouter API key is missing, so culling cannot run.",
      });
      return;
    }

    const brief = readBrief(row);
    const model = getModel(row.model_id);
    const attempts = await Promise.all(
      slots.map(async (slot) => ({
        slot,
        attempt: await generateAttempt({
          jobId,
          provider,
          modelId: row.model_id,
          prompt: slot.prompt,
          aspectRatio: explicitAspectRatio(slot.generateRatio),
          requestedRatio: slot.requestedRatio,
          resolution: generationTier(model),
          quality: model?.quality,
          longSide: clampLongSide(row.long_side),
        }),
      })),
    );

    let batchErrors = 0;
    let batchHadSuccess = false;
    let lastError = "";
    let creditStop = false;
    for (const item of attempts) {
      const slot = item.slot;
      const attempt = item.attempt;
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
        continue;
      }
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
        continue;
      }

      try {
        const review = await reviewImage(attempt.jpeg, brief, {
          visualStyle: row.visual_style,
          lighting: row.lighting,
          framing: row.framing,
          people: row.people,
          copySpace: row.copy_space,
        });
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
          reason: redactSecrets(review.reason),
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
    }

    if (creditStop) {
      updateJob(jobId, {
        status: "failed",
        error: OPENROUTER_CREDIT_MESSAGE,
      });
      return;
    }
    if (batchHadSuccess) consecutiveErrors = 0;
    else consecutiveErrors += batchErrors;
    if (consecutiveErrors >= 3) {
      updateJob(jobId, {
        status: "failed",
        error: lastError || "Generation failed",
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
            );
            saveImageAgency(result.task.imageId, result.task.agencyRel);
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

export async function keywordKeptImages(jobId: string): Promise<void> {
  const locks = keywordSet();
  if (locks.has(jobId)) return;
  locks.add(jobId);
  try {
    const row = getJobRow(jobId);
    if (!row) return;
    if (!photoKeyworderConfigured()) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "The PhotoKeyworder API key is missing.",
      });
      return;
    }

    const brief = readBrief(row);
    const images = listImages(jobId).filter((image) => image.verdict === "keep");
    let credits: number | null = row.keyword_credits ?? knownPhotoKeyworderCredits();

    updateJob(jobId, { keywordStatus: "running", keywordError: null });
    let ok = 0;
    let failed = 0;
    let lastError = "";
    let creditBlocked = false;

    const pending: UpscaleTask[] = [];
    let alreadyAgency = 0;

    for (let index = 0; index < images.length; index += 1) {
      const image = images[index]!;
      const stored = getImageRow(image.id);
      if (!stored?.file_rel) {
        failed += 1;
        lastError = "File missing";
        continue;
      }
      const absolute = absoluteImagePath(stored.file_rel);
      const alreadyKeyworded = Boolean(
        image.title && image.keywords && image.keywords.length > 0,
      );
      let meta: PhotoKeyworderMetadata | null = alreadyKeyworded
        ? {
            title: image.title ?? "",
            description: image.description ?? image.title ?? "",
            keywords: image.keywords ?? [],
            creditsLeft: credits,
            generationId: null,
          }
        : null;

      if (!meta) {
        if (credits != null && credits < 1) {
          creditBlocked = true;
          lastError = PK_EMPTY;
          failed += 1;
          break;
        }
        try {
          const jpeg = fs.readFileSync(absolute);
          meta = await keywordImage({
            jpeg,
            filename: path.basename(absolute),
            suggestion: brief.themeEn,
            compoundKeywords: readLocalSettings().compoundKeywords,
          });
          await writeStockMetadata(absolute, meta);
          saveImageKeywords(image.id, meta);
          if (meta.creditsLeft != null) {
            credits = meta.creditsLeft;
            rememberPhotoKeyworderCredits(meta.creditsLeft);
          } else if (credits != null) {
            credits -= 1;
          }
        } catch (error) {
          failed += 1;
          if (creditExhausted(error)) {
            lastError = PK_EMPTY;
            creditBlocked = true;
            credits = 0;
            rememberPhotoKeyworderCredits(0);
            break;
          }
          lastError = clientError(error, "Keywording failed");
          continue;
        }
      }

      const agencyRel = path.join("jobs", jobId, `${image.id}-agency.jpg`);
      const agencyReady =
        stored.agency_rel === agencyRel &&
        fs.existsSync(absoluteImagePath(agencyRel));
      if (agencyReady) {
        ok += 1;
        alreadyAgency += 1;
        continue;
      }

      pending.push({
        imageId: image.id,
        source: absolute,
        meta,
        agencyRel,
        exportIndex: index,
        serialRetry: false,
      });
    }

    if (pending.length > 0) {
      const upscaled = await upscalePending(jobId, pending, alreadyAgency);
      ok += upscaled.ok;
      failed += upscaled.failed;
      if (upscaled.lastError) lastError = upscaled.lastError;
    }

    if (images.length === 0) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "No kept images to send to PhotoKeyworder.",
        keywordCredits: credits,
      });
      return;
    }

    if (failed === 0) {
      updateJob(jobId, {
        keywordStatus: "done",
        keywordError: null,
        keywordCredits: credits,
      });
      return;
    }

    if (lastError && lastError !== PK_EMPTY) {
      updateJob(jobId, {
        keywordStatus: ok > 0 ? "partial" : "failed",
        keywordError: redactSecrets(lastError).slice(0, 400),
        keywordCredits: credits,
      });
      return;
    }

    updateJob(jobId, {
      keywordStatus: ok > 0 ? "partial" : "failed",
      keywordError: creditBlocked ? PK_EMPTY : redactSecrets(lastError).slice(0, 400) || "Keywording is incomplete.",
      keywordCredits: creditBlocked ? (credits ?? 0) : credits,
    });
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
