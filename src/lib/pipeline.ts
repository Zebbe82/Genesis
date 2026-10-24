import type { JobImage, JobView } from "./types";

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
  const keywording = job.pipelineStage === "keyword" || job.keywordStatus === "running";
  const exporting = job.pipelineStage === "export" || Boolean(job.upscale);
  if (keywording && job.keywordStatus !== "done") return "Step 2/3: Bulk Keywording (10x)";
  if (job.upscale && job.upscale.total > 0) {
    return "Step 3/3: Bulk 4x Upscaling";
  }
  if (exporting && job.status !== "done") {
    return job.upscaleEnabled === false ? "Step 3/3: Exporting JPEGs" : "Step 3/3: Bulk 4x Upscaling";
  }
  if (job.status === "stopped") return "Batch stopped by user";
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

export function batchProgress(job: JobView, folder: string | null): { percent: number; stepTitle: string; stages: StageLine[] } {
  const target = Math.max(1, job.targetCount);
  const keptImages = job.images.filter((image) => image.verdict === "keep");
  const rejected = job.images.filter((image) => image.verdict === "reject").length;
  const keyworded = keptImages.filter(keywordedImage).length;
  const upscaled = keptImages.filter((image) => image.agencyReady).length;
  const saved = upscaled;
  const rejectNote = rejected > 0 ? ` (${rejected} rejected)` : "";
  const stillGenerating =
    job.status === "running" && (job.pipelineStage === "generate" || !job.pipelineStage);
  const stopped = job.status === "stopped";
  const generationDone = !stillGenerating && !stopped && job.keptCount >= job.targetCount;
  const generationDetail = stopped
    ? "Batch stopped by user"
    : stillGenerating
      ? `${job.keptCount} / ${job.targetCount} kept${rejectNote} — Generating...`
      : generationDone
        ? `${job.targetCount} / ${job.targetCount} kept — Done`
        : `${job.keptCount} / ${job.targetCount} kept${rejectNote} — ${job.status === "failed" ? "Stopped" : "Finished"}`;

  let keywordDetail = "Waiting for kept images";
  let keywordState: StageState = "wait";
  if (job.keywordStatus === "running" && keptImages.length > 0) {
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
  const saveDenom = keptImages.length || job.targetCount;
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

  const upscaleTitle = job.upscaleEnabled === false ? "Export JPEGs" : "4x GPU Upscaling";
  return {
    percent,
    stepTitle: batchStepTitle(job),
    stages: [
      { title: "Generation & QA Culling", detail: generationDetail, state: stillGenerating ? "run" : stopped ? "wait" : "done" },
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
    if (job.keywordStatus === "running") return "Keywording in progress...";
    return "Waiting for keywords";
  }
  if (!image.agencyReady) {
    if (job.upscaleEnabled === false) return "Exporting JPEG...";
    const first = kept.find((item) => keywordedImage(item) && !item.agencyReady);
    if (job.upscale && first?.id === image.id) {
      return job.upscale.done === 0 ? "Preparing 4x upscaler..." : "Upscaling 4x on GPU...";
    }
    return "Preparing 4x upscaler...";
  }
  return "Saved to folder";
}
