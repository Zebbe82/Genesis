import { creativeRules, type CreativeControls } from "./creative";
import { chatTextFailover, extractJson, isOpenRouterCreditError, openRouterConfigured, VISION_MODEL_CHAIN } from "./openrouter";
import { assembleThemeScenes, twistShare } from "./theme-scenes";
import type { Brief } from "./types";

/** Fast text model for on-theme scene lists. Image models are not used here. */
export const SCENE_PLAN_MODEL = "google/gemini-3.1-flash-lite";

/** How many new scenes to ask for at a time so a 500-image batch does not plan everything up front. */
export const SCENE_CHUNK = 30;

/** At or below this, a custom theme is used as the scene text instead of being expanded. */
export const DIRECT_VARIETY = 0.15;

function readScenes(text: string): string[] {
  try {
    const parsed = extractJson(text) as { scenes?: unknown };
    if (!Array.isArray(parsed.scenes)) return [];
    return parsed.scenes
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** System prompt for one chunk of scenes. Illustration and 3D never ask for a camera. */
export function scenePlannerSystem(variety: number, creative?: CreativeControls): string {
  const style = creative?.visualStyle ?? "photo";
  const rules = creative ? creativeRules(creative).join(" ") : "";
  const medium =
    style === "illustration"
      ? "Every scene is a 2D flat vector digital illustration, stylized graphic artwork, not a photograph. Do not mention a camera, a lens, a photograph, photographic lighting, depth of field, or a DSLR. Name the illustrated look in every scene."
      : style === "render3d"
        ? "Every scene is a 3D stylized studio render with modeled geometry, not a real-world photograph. Do not mention a camera, a lens, a photograph, photographic lighting, depth of field, or a DSLR. Name the 3D render look in every scene."
        : "Subject, action, setting, light, and camera belong to the same moment.";
  const share = twistShare(variety);
  const varietyLine =
    variety <= 0.15
      ? "Variety at or below 0.15 means classic, literal commercial scenes only. Do not add ironic, humorous, or out-of-season twists."
      : `Mix about ${Math.round((1 - share) * 100)}% classic commercial scenes with about ${Math.round(share * 100)}% bold, quirky, ironic, humorous, paradoxical, and out-of-context stock concepts for this exact theme. Unexpected occupations, the wrong season, a paradoxical location, burnout, and visual gags are allowed. Do not repeat an angle already used.`;
  return `Return JSON only. No markdown. {"scenes":["one sentence","another sentence"]}
Every scene is one coherent commercial microstock picture about the requested theme.
Every scene must contain the exact theme words given by the user.
${medium}
${varietyLine}
Do not repeat a scene listed as already used.
${rules}`;
}

/**
 * Asks OpenRouter for distinct commercial scenes about the theme.
 * If that call is missing or fails, the local theme bank is used.
 * A credit error is rethrown so the job does not start.
 */
export async function planThemeScenes(input: {
  brief: Brief;
  count: number;
  variety: number;
  creative?: CreativeControls;
  avoid?: readonly string[];
}): Promise<string[]> {
  const themeEn = input.brief.themeEn.trim() || input.brief.themeIt.trim() || "the subject";
  const themeIt = input.brief.themeIt.trim() || themeEn;
  const variety = Number.isFinite(input.variety) ? Math.min(1, Math.max(0, input.variety)) : 1;
  const rules = input.creative ? creativeRules(input.creative).join(" ") : "";
  const drafts: string[] = [];
  const direction = input.brief.notes.map((note) => note.trim()).filter(Boolean).join(" ");
  if (direction) drafts.push(`${themeEn}. ${direction}`);

  const avoided = (input.avoid ?? []).map((scene) => scene.trim()).filter(Boolean).slice(-30);
  if (openRouterConfigured() && input.count > 0) {
    try {
      const text = await chatTextFailover({
        models: [SCENE_PLAN_MODEL, ...VISION_MODEL_CHAIN],
        temperature: variety > 0.5 ? 0.7 : 0.2,
        timeoutMs: 45_000,
        system: scenePlannerSystem(variety, input.creative),
        user: `Theme words that must appear in every scene: ${themeEn}
Theme label: ${themeIt}
Variety: ${variety}
How many scenes: ${input.count}
Optional direction, ignored when empty: ${direction || "none"}
Creative rules: ${rules || "none"}
Already used angles, do not repeat: ${avoided.length > 0 ? avoided.join(" | ") : "none"}`,
      });
      drafts.push(...readScenes(text));
    } catch (error) {
      if (isOpenRouterCreditError(error)) throw error;
    }
  }

  return assembleThemeScenes({
    themeEn,
    drafts,
    count: input.count,
    variety,
    avoid: avoided,
  });
}
