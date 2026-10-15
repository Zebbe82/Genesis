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
import { CREDIT_REQUIRED, getBalance, refundCredit, tryDebit } from "./credit";
import { generateImage } from "./openrouter";
import { keywordImage, photoKeyworderConfigured } from "./photokeyworder";
import { reviewImage } from "./qa";
import { redactSecrets } from "./redact";
import { explicitAspectRatio } from "./ratios";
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

function clientError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return redactSecrets(message).slice(0, 400);
}

async function finishCulling(row: JobRow): Promise<void> {
  updateJob(row.id, { status: "done" });
  if (row.auto_keyword) await keywordKeptImages(row.id);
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
        error: "Questo lotto non può continuare.",
      });
      return;
    }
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

    if (!tryDebit(1)) {
      updateJob(jobId, { status: "failed", error: CREDIT_REQUIRED });
      return;
    }

    const imageId = crypto.randomUUID();
    let generated = false;
    try {
      const model = getModel(row.model_id);
      const raw = await generateImage({
        modelId: row.model_id,
        prompt: slot.prompt,
        aspectRatio: explicitAspectRatio(slot.requestedRatio),
        resolution: model?.resolution,
        quality: model?.quality,
      });
      generated = true;
      const fitted = await fitToRatio(raw, slot.requestedRatio);
      const relative = path.join("jobs", jobId, `${imageId}.jpg`);
      const absolute = absoluteImagePath(relative);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, fitted.jpeg);

      if (!tryDebit(1)) {
        insertImage({
          id: imageId,
          jobId,
          slotIndex: slot.index,
          prompt: slot.prompt,
          style: slot.style,
          requestedRatio: slot.requestedRatio,
          generateRatio: slot.requestedRatio,
          cropped: fitted.cropped,
          fileRel: relative,
          verdict: "error",
          verdictSource: "generation",
          reason: CREDIT_REQUIRED,
        });
        updateJob(jobId, { status: "failed", error: CREDIT_REQUIRED });
        return;
      }

      let review;
      try {
        review = await reviewImage(fitted.jpeg, readBrief(row));
      } catch (error) {
        refundCredit(1);
        throw error;
      }

      insertImage({
        id: imageId,
        jobId,
        slotIndex: slot.index,
        prompt: slot.prompt,
        style: slot.style,
        requestedRatio: slot.requestedRatio,
        generateRatio: slot.requestedRatio,
        cropped: fitted.cropped,
        fileRel: relative,
        verdict: review.verdict,
        verdictSource: "qa",
        reason: redactSecrets(review.reason),
      });
      consecutiveErrors = 0;
    } catch (error) {
      if (!generated) refundCredit(1);
      consecutiveErrors += 1;
      const message = clientError(error, "Generazione fallita");
      insertImage({
        id: imageId,
        jobId,
        slotIndex: slot.index,
        prompt: slot.prompt,
        style: slot.style,
        requestedRatio: slot.requestedRatio,
        generateRatio: slot.requestedRatio,
        cropped: false,
        fileRel: null,
        verdict: "error",
        verdictSource: "generation",
        reason: message,
      });
      if (consecutiveErrors >= 3) {
        updateJob(jobId, {
          status: "failed",
          error: message,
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
      console.error("keywording refused: provider is not configured");
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: "Keywording non disponibile sul server.",
      });
      return;
    }

    const brief = readBrief(row);
    const images = listImages(jobId).filter((image) => image.verdict === "keep");
    const pending = images.filter(
      (image) => !(image.title && image.keywords && image.keywords.length > 0),
    );
    if (pending.length > 0 && getBalance() < 1) {
      updateJob(jobId, {
        keywordStatus: "failed",
        keywordError: CREDIT_REQUIRED,
      });
      return;
    }

    updateJob(jobId, { keywordStatus: "running", keywordError: null });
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
      if (!tryDebit(1)) {
        failed += 1;
        lastError = CREDIT_REQUIRED;
        break;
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
        refundCredit(1);
        failed += 1;
        lastError = clientError(error, "Keywording fallito");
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
      keywordError: redactSecrets(lastError).slice(0, 400),
      keywordCredits: credits,
    });
  } finally {
    locks.delete(jobId);
  }
}

export function jobDirectory(jobId: string): string {
  return path.join(dataDir(), "jobs", jobId);
}
