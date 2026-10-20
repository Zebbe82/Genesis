import { briefIssues } from "@/lib/brief";
import { createJob, listJobSummaries } from "@/lib/db";
import { MAX_TARGET, SAFETY_MULTIPLIER, resolveModelId } from "@/lib/models";
import { chatText, extractJson, isOpenRouterCreditError, openRouterConfigured } from "@/lib/openrouter";
import { buildPlan, clampVariety, localAxes, type Axes } from "@/lib/planner";
import { startBlocker } from "@/lib/preflight";
import { providerForModel } from "@/lib/providers";
import { redactSecrets } from "@/lib/redact";
import { clampLongSide } from "@/lib/ratios";
import { clampGenerationLanes, kickJob } from "@/lib/runner";
import { readLocalSettings } from "@/lib/settings";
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
  };
}

async function axesFor(brief: Brief): Promise<Axes | undefined> {
  if (!openRouterConfigured()) return undefined;
  try {
    const text = await chatText({
      system: `Return JSON only with diverse English microstock coverage axes:
{"subjects":["12 concrete different subjects"],"settings":["8 settings"],"framings":["6 framings"],"lights":["6 lighting descriptions"]}
A concept is the action plus the main object. Camera angle, lighting, and rewording are not a new concept.
"Milk poured into coffee", "cream cascading into a latte from the side", and "another cup of coffee" are one concept: return at most one subject from that family.
Each subject must be a different concept and a different composition. Stay on the theme. Do not ask for text in the image. Avoid hand close-ups. When a subject includes a person, they are small, turned away, or partly out of frame.`,
      temperature: 0.7,
      user: `Theme: ${brief.themeEn}. Italian order theme: ${brief.themeIt}. Frames: ${brief.frames}. Empty center: ${brief.centralCopyspace}.`,
      timeoutMs: 45_000,
    });
    const parsed = extractJson(text) as Partial<Axes>;
    if (!Array.isArray(parsed.subjects) || parsed.subjects.length < 4) return undefined;
    return {
      subjects: parsed.subjects.map((item) => String(item)).slice(0, 16),
      settings: Array.isArray(parsed.settings)
        ? parsed.settings.map((item) => String(item)).slice(0, 10)
        : localAxes(brief.themeEn).settings,
      framings: Array.isArray(parsed.framings)
        ? parsed.framings.map((item) => String(item)).slice(0, 8)
        : localAxes(brief.themeEn).framings,
      lights: Array.isArray(parsed.lights)
        ? parsed.lights.map((item) => String(item)).slice(0, 8)
        : localAxes(brief.themeEn).lights,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "planner";
    if (isOpenRouterCreditError(error)) throw error;
    console.warn("prompt planner fallback", redactSecrets(message));
    return undefined;
  }
}

export async function POST(request: Request) {
  try {
    return await createBatch(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Avvio non riuscito.";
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
  } | null;

  const orderText = body?.orderText?.trim() ?? "";
  const targetCount = Number(body?.targetCount);
  const brief = asBrief(body?.brief);
  const modelId = resolveModelId(body?.modelId);
  const provider = providerForModel(modelId);
  const model = provider?.models.find((item) => item.id === modelId);
  if (orderText.length < 3 || !brief || !model) {
    return Response.json({ error: "Ordine, lettura o modello incompleti." }, { status: 400 });
  }
  if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > MAX_TARGET) {
    return Response.json(
      { error: `Il numero di immagini buone deve essere tra 1 e ${MAX_TARGET}.` },
      { status: 400 },
    );
  }
  const issues = briefIssues(brief, targetCount);
  if (issues.length > 0) {
    return Response.json({ error: issues[0] }, { status: 400 });
  }
  if (brief.ratios.some((item) => item.ratio.trim().toLowerCase() === "auto")) {
    return Response.json(
      { error: "Il formato è quello che hai scelto. Non si usa auto." },
      { status: 400 },
    );
  }
  if (!readLocalSettings().outputFolder) {
    return Response.json(
      { error: "Scegli la cartella dove salvare i JPEG." },
      { status: 400 },
    );
  }
  const blocked = await startBlocker(model.id, targetCount);
  if (blocked) {
    return Response.json({ error: blocked }, { status: 400 });
  }

  const safetyCap = targetCount * SAFETY_MULTIPLIER;
  const axes = await axesFor(brief);
  const plan = buildPlan({
    brief,
    modelId: model.id,
    safetyCap,
    axes,
    variety: clampVariety(Number(body?.variety ?? 1)),
  });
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
  });
  kickJob(id);
  return Response.json({ id }, { status: 201 });
}
