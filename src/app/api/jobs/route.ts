import { briefIssues } from "@/lib/brief";
import { parseCreative } from "@/lib/creative";
import { createJob, listJobSummaries } from "@/lib/db";
import { MAX_TARGET, attemptBudget, resolveModelId } from "@/lib/models";
import { buildPlan, clampVariety } from "@/lib/planner";
import { DIRECT_VARIETY, SCENE_CHUNK, planThemeScenes } from "@/lib/scene-plan";
import { startBlocker } from "@/lib/preflight";
import { providerForModel } from "@/lib/providers";
import { redactSecrets } from "@/lib/redact";
import { clampLongSide } from "@/lib/ratios";
import { clampGenerationLanes, kickJob } from "@/lib/runner";
import { parseCullingMode, readLocalSettings } from "@/lib/settings";
import { DESTINATION_REQUIRED } from "@/lib/user-messages";
import type { Brief } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ jobs: listJobSummaries() });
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
    longSide?: number;
    variety?: number;
    lanes?: number;
    customTheme?: boolean;
    visualStyle?: unknown;
    lighting?: unknown;
    framing?: unknown;
    people?: unknown;
    copySpace?: unknown;
    upscaleEnabled?: unknown;
    cullingMode?: unknown;
  } | null;

  const orderText = body?.orderText?.trim() ?? "";
  const targetCount = Number(body?.targetCount);
  const brief = asBrief(body?.brief);
  const modelId = resolveModelId(body?.modelId);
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
  if (!readLocalSettings().outputFolder?.trim()) {
    return Response.json({ error: DESTINATION_REQUIRED }, { status: 400 });
  }
  const blocked = await startBlocker(model.id, targetCount);
  if (blocked) {
    return Response.json({ error: blocked }, { status: 400 });
  }

  const safetyCap = attemptBudget(targetCount);
  const variety = clampVariety(Number(body?.variety ?? 1));
  const creative = parseCreative(body);
  const direct = body?.customTheme === true && variety <= DIRECT_VARIETY;
  const chunk = direct ? safetyCap : Math.min(SCENE_CHUNK, safetyCap);
  const scenes = direct
    ? [brief.themeEn]
    : await planThemeScenes({ brief, count: chunk, variety, creative });
  const plan = buildPlan({
    brief,
    modelId: model.id,
    safetyCap: chunk,
    scenes,
    variety: direct ? 0 : variety,
    creative,
    directText: direct ? brief.themeEn : undefined,
  });
  const settings = readLocalSettings();
  const outputFolder = settings.outputFolder;
  const upscaleEnabled = typeof body?.upscaleEnabled === "boolean" ? body.upscaleEnabled : settings.upscaleEnabled;
  const cullingMode = parseCullingMode(body?.cullingMode, settings.cullingMode);
  const id = crypto.randomUUID();
  createJob({
    id,
    orderText,
    targetCount,
    brief,
    modelId: model.id,
    autoKeyword: true,
    safetyCap,
    simulation: false,
    plan,
    longSide: clampLongSide(Number(body?.longSide)),
    generationLanes: clampGenerationLanes(Number(body?.lanes)),
    visualStyle: creative.visualStyle,
    lighting: creative.lighting,
    framing: creative.framing,
    people: creative.people,
    copySpace: creative.copySpace,
    outputFolder,
    upscaleEnabled,
    cullingMode,
  });
  kickJob(id);
  return Response.json({ id }, { status: 201 });
}
