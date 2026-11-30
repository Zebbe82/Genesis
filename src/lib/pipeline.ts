import type { JobImage, JobView } from "./types";
import { isMidjourneyModel } from "./midjourney";
import { USER_STOP_MESSAGE } from "./user-messages";

export function emptyBatchMessage(job: JobView): string {
  if (job.status === "paused") return "The batch is paused. Saved images will stay in this batch when you resume.";
  if (job.status === "stopped") return "No images were saved in Genesis before the batch stopped.";
  if (isMidjourneyModel(job.modelId)) {
    if (job.status === "failed" || job.generationActivity === "unavailable") return "No MJ image files are available in Genesis. See the batch message and download diagnostics.";
    if (job.generationActivity === "downloading") return "MJ has completed a job. Downloading its images into Genesis…";
    if (job.generationActivity === "saving") return "MJ image files received. Saving local previews…";
    return "Waiting for image files from Midjourney. No local images have been received yet.";
  }
  return job.status === "failed" ? "No local images are available. See the batch message." : "No images yet. Waiting for the first generated file.";
}

export type StageState = "done" | "run" | "wait";

export type StageLine = {
  title: string;
  detail: string;
  state: StageState;
};

function keywordedImage(image: JobImage): boolean {
  return Boolean(image.title) && (image.keywords?.length ?? 0) > 0;
}

export function batchStepTitle(job: JobView): string {
  if (job.keywordStatus === "awaiting_connection") return "Keywording paused";
  if (job.status === "paused") return "Batch paused";
  if (job.status === "running" && job.cullSavedOnly) return "Checking saved images";
  if (job.status === "stopped" && job.cullSavedOnly && !job.error) return "Saved images checked";
  const keywording = job.pipelineStage === "keyword" || job.keywordStatus === "running";
  const exporting = job.pipelineStage === "export" || Boolean(job.upscale);
  if (keywording && job.keywordStatus !== "done") return "Step 2/3: Bulk Keywording (10x)";
  if (job.upscale && job.upscale.total > 0) {
    return "Step 3/3: AI upscaling";
  }
  if (exporting) {
    return job.upscaleEnabled === false ? "Step 3/3: Exporting JPEGs" : "Step 3/3: AI upscaling";
  }
  if (job.keywordError || job.keywordStatus === "partial" || job.keywordStatus === "failed") return "Delivery incomplete";
  if (job.status === "stopped") return job.error === USER_STOP_MESSAGE ? "Batch stopped by user" : "Batch stopped";
  if (job.status === "running") {
    return job.cullingMode === "manual" ? "Step 1/3: Generating for your review" : "Step 1/3: Generating & Culling";
  }
  if (
    job.status === "done" &&
    job.cullingMode === "manual" &&
    job.pipelineStage === "generate" &&
    job.keywordStatus !== "done"
  ) {
    return "Review kept images, then send them to PhotoKeyworder";
  }
  if (job.status === "done") return "Batch complete";
  return "Step 1/3: Generating & Culling";
}

export function batchProgress(job: JobView, folder: string | null): { percent: number; complete: boolean; stepTitle: string; stages: StageLine[] } {
  const target = Math.max(1, job.targetCount);
  const keptImages = job.images.filter((image) => image.verdict === "keep");
  const rejected = job.images.filter((image) => image.verdict === "reject").length;
  const keyworded = keptImages.filter(keywordedImage).length;
  const exported = keptImages.filter((image) => image.agencyReady && image.exportPath && keywordedImage(image) && (job.upscaleEnabled === false || image.upscaleStatus === "done")).length;
  const upscaled = job.upscaleEnabled === false ? exported : keptImages.filter((image) => image.agencyReady && image.upscaleStatus === "done").length;
  const saved = exported;
  const unjudged = job.images.filter((image) => image.verdict === "error" && image.verdictSource === "qa").length;
  const rejectNote = `${rejected > 0 ? ` (${rejected} rejected)` : ""}${unjudged > 0 ? ` (${unjudged} not judged)` : ""}`;
  const stillGenerating =
    job.status === "running" && (job.pipelineStage === "generate" || !job.pipelineStage);
  const stopped = job.status === "stopped";
  const generationDone = !stillGenerating && !stopped && job.status !== "paused" && job.keptCount >= job.targetCount;
  const generationDetail = stopped
    ? job.cullSavedOnly && !job.error ? "Saved images checked" : batchStepTitle(job)
    : stillGenerating
      ? `${job.keptCount} / ${job.targetCount} kept${rejectNote} — ${job.cullSavedOnly ? "Checking saved images…" : "Generating..."}`
      : generationDone
        ? `${job.targetCount} / ${job.targetCount} kept — Done`
        : `${job.keptCount} / ${job.targetCount} kept${rejectNote} — ${job.status === "paused" ? "Paused" : job.status === "failed" ? "Stopped" : "Finished"}`;

  let keywordDetail = "Waiting for kept images";
  let keywordState: StageState = "wait";
  if (job.keywordStatus === "awaiting_connection") {
    keywordDetail = `${keyworded} / ${keptImages.length} keyworded · Waiting for PhotoKeyworder reconnection`;
  } else if (job.keywordStatus === "running" && keptImages.length > 0) {
    keywordState = "run";
    const current = Math.min(keyworded + 1, Math.max(keptImages.length, 1));
    keywordDetail = `Keywording image ${current} of ${Math.max(keptImages.length, job.targetCount)}...`;
  } else if (keptImages.length > 0 && keyworded >= keptImages.length) {
    keywordState = "done";
    keywordDetail = `${keyworded} / ${keptImages.length} keyworded — Completed`;
  } else if (keyworded > 0) {
    keywordState = "run";
    keywordDetail = `${keyworded} / ${keptImages.length} keyworded`;
  }

  const exportWord = job.upscaleEnabled === false ? "exported" : "upscaled";
  let upscaleDetail = keptImages.length === 0 ? "Waiting for kept images" : `${upscaled} / ${keptImages.length} ${exportWord}`;
  let upscaleState: StageState = "wait";
  if (job.upscale && job.upscale.total > 0) {
    upscaleState = "run";
    const current = Math.min(job.upscale.done + 1, job.upscale.total);
    upscaleDetail =
      job.upscale.done === 0
        ? `Upscaling image ${current} of ${job.upscale.total} — preparing upscaler...`
        : `Upscaling image ${current} of ${job.upscale.total}...`;
  } else if (keptImages.length > 0 && upscaled >= keptImages.length) {
    upscaleState = "done";
    upscaleDetail = `${upscaled} / ${keptImages.length} ${exportWord} — Completed`;
  } else if (upscaled > 0) {
    upscaleState = "run";
  }

  const place = job.outputFolder || folder || "the destination folder";
  const saveDenom = Math.max(keptImages.length, job.targetCount);
  const saveState: StageState =
    saved > 0 && keptImages.length > 0 && saved >= keptImages.length ? "done" : saved > 0 ? "run" : "wait";
  const percent = Math.min(
    100,
    Math.round(
      (100 *
        (Math.min(job.keptCount, job.targetCount) +
          Math.min(keyworded, job.targetCount) +
          Math.min(upscaled, job.targetCount) +
          Math.min(saved, job.targetCount))) /
        (4 * target),
    ),
  );

  const upscaleTitle = job.upscaleEnabled === false ? "Export JPEGs" : "AI upscale";
  // A rounded 100% or generation finishing alone does not mean files are delivered.
  const complete =
    job.status === "done" && job.pipelineStage === "done" &&
    job.keywordStatus === "done" && !job.upscale && !job.error && !job.keywordError &&
    keptImages.length >= target && keyworded === keptImages.length && saved === keptImages.length &&
    !job.images.some((image) => image.verdict === "pending");
  return {
    percent,
    complete,
    stepTitle: batchStepTitle(job),
    stages: [
      { title: job.cullSavedOnly ? "Saved image culling" : job.cullingMode === "manual" ? "Generation (manual culling)" : "Generation & QA Culling", detail: generationDetail, state: stillGenerating ? "run" : generationDone ? "done" : "wait" },
      { title: "PhotoKeyworder Metadata", detail: keywordDetail, state: keywordState },
      { title: upscaleTitle, detail: upscaleDetail, state: upscaleState },
      { title: "Saved to Folder", detail: `${saved} / ${saveDenom} saved to ${place}`, state: saveState },
    ],
  };
}

export function imageStep(image: JobImage, job: JobView): string | null {
  if (image.verdict !== "keep") return null;
  const kept = job.images.filter((item) => item.verdict === "keep");
  if (!keywordedImage(image)) {
    if (image.metadataWritePending) return "Keywords saved · Waiting to write JPEG";
    if (job.keywordStatus === "awaiting_connection") return "Waiting for PhotoKeyworder reconnection";
    if (job.keywordStatus === "running") return "Keywording in progress...";
    return "Waiting for keywords";
  }
  if (!image.agencyReady || (job.upscaleEnabled && image.upscaleStatus !== "done")) {
    if (job.upscaleEnabled === false) return "Exporting JPEG...";
    const first = kept.find((item) => keywordedImage(item) && !item.agencyReady);
    if (job.upscale && first?.id === image.id) {
      return job.upscale.done === 0 ? "Preparing upscaler..." : "Upscaling image...";
    }
    return "Preparing upscaler...";
  }
  return "Saved to folder";
}
