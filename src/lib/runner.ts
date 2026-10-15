import fs from "node:fs";
import path from "node:path";
import { fitToRatio } from "./crop";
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
  saveImageKeywords,
  updateJob,
} from "./db";
import { getModel } from "./models";
import { writeStockMetadata } from "./metadata";
import { generateImage } from "./openrouter";
import { keywordImage, photoKeyworderConfigured } from "./photokeyworder";
import { reviewImage } from "./qa";
import { fakeVerdict, simulateImage } from "./simulate";
import type { JobRow } from "./db";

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function finishCulling(row: JobRow): Promise<void> {
  if (row.auto_keyword) {
    if (!photoKeyworderConfigured()) {
      updateJob(row.id, {
        status: "done",
        keywordStatus: "missing_token",
        keywordError: null,
      });
      return;
    }
    updateJob(row.id, { status: "done", keywordStatus: "running", keywordError: null });
    await keywordKeptImages(row.id);
    return;
  }
  updateJob(row.id, { status: "done" });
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
    if (row.kept_count >= row.target_count || row.attempt_count >= row.safety_cap) {
      await finishCulling(row);
      return;
    }

    const plan = readPlan(row);
    const slot = plan[row.attempt_count];
    if (!slot) {
      await finishCulling(row);
      return;
    }

    const imageId = crypto.randomUUID();
    try {
      if (row.simulation) await sleep(280);
      const model = getModel(row.model_id);
      const raw = row.simulation
        ? await simulateImage(slot, readBrief(row))
        : await generateImage({
            modelId: row.model_id,
            prompt: slot.prompt,
            aspectRatio: slot.generateRatio,
            resolution: model?.resolution,
            quality: model?.quality,
          });
      const fitted = await fitToRatio(raw, slot.requestedRatio);
      const relative = path.join("jobs", jobId, `${imageId}.jpg`);
      const absolute = absoluteImagePath(relative);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, fitted.jpeg);

      const review = row.simulation
        ? fakeVerdict(slot, readBrief(row))
        : await reviewImage(fitted.jpeg, readBrief(row));

      insertImage({
        id: imageId,
        jobId,
        slotIndex: slot.index,
        prompt: slot.prompt,
        style: slot.style,
        requestedRatio: slot.requestedRatio,
        generateRatio: slot.generateRatio,
        cropped: fitted.cropped,
        fileRel: relative,
        verdict: review.verdict,
        verdictSource: "qa",
        reason: review.reason,
      });
      consecutiveErrors = 0;
    } catch (error) {
      consecutiveErrors += 1;
      const message = error instanceof Error ? error.message : "Generazione fallita";
      insertImage({
        id: imageId,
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
        reason: message.slice(0, 400),
      });
      if (consecutiveErrors >= 3) {
        updateJob(jobId, {
          status: "failed",
          error: message.slice(0, 400),
        });
        return;
      }
    }
  }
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
        keywordStatus: "missing_token",
        keywordError: null,
      });
      return;
    }

    updateJob(jobId, { keywordStatus: "running", keywordError: null });
    const brief = readBrief(row);
    const images = listImages(jobId).filter((image) => image.verdict === "keep");
    let ok = 0;
    let failed = 0;
    let lastError = "";
    let credits: number | null = row.keyword_credits;

    for (const image of images) {
      if (image.title && image.keywords && image.keywords.length > 0) {
        ok += 1;
        continue;
      }
      const stored = getImageRow(image.id);
      if (!stored?.file_rel) {
        failed += 1;
        lastError = "File mancante";
        continue;
      }
      const absolute = absoluteImagePath(stored.file_rel);
      try {
        const jpeg = fs.readFileSync(absolute);
        const meta = await keywordImage({
          jpeg,
          filename: path.basename(absolute),
          suggestion: brief.themeEn,
        });
        await writeStockMetadata(absolute, meta);
        saveImageKeywords(image.id, meta);
        if (meta.creditsLeft != null) credits = meta.creditsLeft;
        ok += 1;
      } catch (error) {
        failed += 1;
        lastError = error instanceof Error ? error.message : "Keywording fallito";
      }
    }

    if (images.length === 0) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "Nessuna immagine tenuta da mandare a PhotoKeyworder.",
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

    updateJob(jobId, {
      keywordStatus: ok > 0 ? "partial" : "failed",
      keywordError: lastError.slice(0, 400),
      keywordCredits: credits,
    });
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
