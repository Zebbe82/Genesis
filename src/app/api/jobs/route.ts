import { briefIssues } from "@/lib/brief";
import { labEnabled } from "@/lib/lab-enabled";
import { parseCreative } from "@/lib/creative";
import { createJob, listJobSummaries } from "@/lib/db";
import { MJ_IMAGES_PER_JOB, clampMidjourneyJobs, isMidjourneyModel, midjourneyAttemptBudget, normalizeMidjourneySettings } from "@/lib/midjourney";
import { MAX_TARGET, attemptBudget, PRIMARY_CULL_MODEL, resolveModelId } from "@/lib/models";
import { buildPlan, clampVariety } from "@/lib/planner";
import { SCENE_CHUNK } from "@/lib/scene-plan";
import { startBlocker } from "@/lib/preflight";
import { providerForModel } from "@/lib/providers";
import { redactSecrets } from "@/lib/redact";
import { clampGenerationLanes, kickJob } from "@/lib/runner";
import { parseCullingMode, readLocalSettings } from "@/lib/settings";
import { DESTINATION_REQUIRED } from "@/lib/user-messages";
import type { Brief } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ jobs: labEnabled() ? listJobSummaries(-1, true) : listJobSummaries() });
}

function asBrief(value: unknown): Brief | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Brief;
  if (!Array.isArray(record.ratios) || typeof record.themeIt !== "string") return null;
  return {
    themeIt: record.themeIt,
    themeEn: record.themeEn || record.themeIt,
    photoCount: Number(record.photoCount),
    illustrationCount: Number(record.illustrationCount),
    ratios: record.ratios.map((item) => ({
      ratio: String(item.ratio),
      count: Number(item.count),
    })),
    frames: Boolean(record.frames),
    centralCopyspace: Boolean(record.centralCopyspace),
    noText: record.noText !== false,
    notes: Array.isArray(record.notes) ? record.notes.map((note) => String(note)) : [],
    baseSubject: typeof record.baseSubject === "string" ? record.baseSubject : undefined,
  };
}

export async function POST(request: Request) {
  try {
    return await createBatch(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start the batch.";
    return Response.json({ error: redactSecrets(message).slice(0, 400) }, { status: 500 });
  }
}

async function createBatch(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    orderText?: string;
    targetCount?: number;
    brief?: unknown;
    modelId?: string;
    variety?: number;
    lanes?: number;
    customTheme?: boolean;
    visualStyle?: unknown;
    lighting?: unknown;
    framing?: unknown;
    people?: unknown;
    copySpace?: unknown;
    background?: unknown;
    upscaleEnabled?: unknown;
    cullingMode?: unknown;
    judgeModel?: string;
    labSample?: boolean;
    midjourney?: unknown;
  } | null;

  const orderText = body?.orderText?.trim() ?? "";
  const targetCount = Number(body?.targetCount);
  const brief = asBrief(body?.brief);
  const modelId = resolveModelId(body?.modelId);
  const labSample = labEnabled();
  if (body?.labSample && !labSample) return Response.json({ error: "The culling laboratory is not available in this version." }, { status: 400 });
  if (body?.judgeModel && body.judgeModel !== PRIMARY_CULL_MODEL) return Response.json({ error: "Automatic quality checking uses the built-in judge." }, { status: 400 });
  const provider = providerForModel(modelId);
  const model = provider?.models.find((item) => item.id === modelId);
  if (orderText.length < 3 || !brief || !model) {
    return Response.json({ error: "Theme, brief, or model is incomplete." }, { status: 400 });
  }
  if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > MAX_TARGET) {
    return Response.json(
      { error: `Good images must be between 1 and ${MAX_TARGET}.` },
      { status: 400 },
    );
  }
  const issues = briefIssues(brief, targetCount);
  if (issues.length > 0) {
    return Response.json({ error: issues[0] }, { status: 400 });
  }
  if (brief.ratios.some((item) => item.ratio.trim().toLowerCase() === "auto")) {
    return Response.json(
      { error: "Use the aspect ratio you chose. Auto is not sent." },
      { status: 400 },
    );
  }
  if (!labSample && !readLocalSettings().outputFolder?.trim()) {
    return Response.json({ error: DESTINATION_REQUIRED }, { status: 400 });
  }
  const blocked = await startBlocker(model.id, targetCount, labSample);
  if (blocked) {
    return Response.json({ error: blocked }, { status: 400 });
  }

  const settings = readLocalSettings();
  const cullingMode = labSample ? "manual" : parseCullingMode(body?.cullingMode, settings.cullingMode);
  const midjourney = isMidjourneyModel(model.id) ? normalizeMidjourneySettings(body?.midjourney) : null;
  const safetyCap = midjourney
    ? midjourneyAttemptBudget(targetCount, cullingMode === "manual" ? MJ_IMAGES_PER_JOB : midjourney.maxKeep)
    : attemptBudget(targetCount);
  const variety = clampVariety(Number(body?.variety ?? 0));
  const creative = parseCreative(body);
  const chunk = Math.min(SCENE_CHUNK, safetyCap);
  const plan = buildPlan({
    brief,
    modelId: model.id,
    safetyCap: chunk,
    variety,
    creative,
  });
  const outputFolder = settings.outputFolder;
  const upscaleEnabled = typeof body?.upscaleEnabled === "boolean" ? body.upscaleEnabled : settings.upscaleEnabled;
  const id = crypto.randomUUID();
  createJob({
    id,
    orderText,
    targetCount,
    brief,
    modelId: model.id,
    autoKeyword: !labSample,
    labSample,
    safetyCap,
    simulation: false,
    plan,
    longSide: 0,
    generationLanes: isMidjourneyModel(model.id)
      ? clampMidjourneyJobs(Number(body?.lanes))
      : clampGenerationLanes(Number(body?.lanes)),
    midjourney,
    visualStyle: creative.visualStyle,
    lighting: creative.lighting,
    framing: creative.framing,
    people: creative.people,
    copySpace: creative.copySpace,
    background: creative.background,
    outputFolder: labSample ? null : outputFolder,
    upscaleEnabled: !labSample && upscaleEnabled,
    cullingMode,
    keywording: settings.keywording,
    judgeModel: PRIMARY_CULL_MODEL,
  });
  kickJob(id);
  return Response.json({ id }, { status: 201 });
}
