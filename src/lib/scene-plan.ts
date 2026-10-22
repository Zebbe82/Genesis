import { conceptOf, conceptsConflict } from "./concepts";
import { creativeRules, type CreativeControls } from "./creative";
import { chatTextFailover, extractJson, isOpenRouterCreditError, openRouterConfigured, VISION_MODEL_CHAIN } from "./openrouter";
import { assembleThemeScenes, enforceSubject, twistShare } from "./theme-scenes";
import { coreSubject } from "./themes";
import type { Brief } from "./types";

/** Fast text model for on-theme scene lists. Image models are not used here. */
export const SCENE_PLAN_MODEL = "google/gemini-3.1-flash-lite";

/** How many new scenes to ask for at a time so a 500-image batch does not plan everything up front. */
export const SCENE_CHUNK = 30;

/** At or below this, a custom theme is used as the scene text instead of being expanded. */
export const DIRECT_VARIETY = 0.15;

const SCENE_MEMORY_LIMIT = 180;

const sceneMemory: { theme: string; scene: string }[] = [];

/** Recent scene lines for one theme, oldest first. */
export function rememberedScenes(theme: string, limit = 40): string[] {
  const key = theme.trim().toLowerCase();
  if (!key) return [];
  return sceneMemory
    .filter((item) => item.theme === key)
    .map((item) => item.scene)
    .slice(-limit);
}

/** Remembers scenes so the next batch on this theme can avoid them. */
export function rememberScenes(theme: string, scenes: readonly string[]): void {
  const key = theme.trim().toLowerCase();
  if (!key) return;
  for (const scene of scenes) {
    const text = scene.trim();
    if (!text) continue;
    sceneMemory.push({ theme: key, scene: text });
  }
  while (sceneMemory.length > SCENE_MEMORY_LIMIT) sceneMemory.shift();
}

export function clearSceneMemory(): void {
  sceneMemory.length = 0;
}

/** 0.55 through low and medium variety, rising to 0.85 at variety 1. */
export function sceneTemperature(variety: number): number {
  const span = Math.min(1, Math.max(0, Number.isFinite(variety) ? variety : 1));
  if (span <= 0.5) return 0.55;
  return Math.round((0.55 + ((span - 0.5) / 0.5) * 0.3) * 100) / 100;
}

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

function roleLockLine(subject: string): string {
  const role = subject.trim();
  if (!role) return "";
  if (/\bchef\b/i.test(role)) {
    return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. Variety must come from the culinary action, dish, kitchen, mood, angle, or a comical kitchen predicament, such as flambéing a pan, kneading pizza dough, a sushi chef, a pastry chef dropping a cake, a street-food grill, or a stressed chef with burnt toast. Never change "chef" into "biker", "DJ", or an unrelated profession.`;
  }
  return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. Variety must come from the action, setting, mood, angle, or a comical predicament. Never change that role into a different profession such as a biker, DJ, mechanic, or rockstar.`;
}

/** System prompt for one chunk of scenes. Illustration and 3D never ask for a camera. */
export function scenePlannerSystem(variety: number, creative?: CreativeControls, subject = ""): string {
  const style = creative?.visualStyle ?? "photo";
  const rules = creative ? creativeRules(creative, subject).join(" ") : "";
  const medium =
    style === "illustration"
      ? "Every scene is a 2D flat vector digital illustration, stylized graphic artwork, not a photograph. Do not mention a camera, a lens, a photograph, photographic lighting, depth of field, or a DSLR. Name the illustrated look in every scene."
      : style === "render3d"
        ? "Every scene is a 3D stylized studio render with modeled geometry, not a real-world photograph. Do not mention a camera, a lens, a photograph, photographic lighting, depth of field, or a DSLR. Name the 3D render look in every scene."
        : "Subject, action, setting, light, and camera belong to the same moment.";
  const share = twistShare(variety);
  const lock = roleLockLine(subject);
  const varietyLine =
    variety <= 0.15
      ? "Variety at or below 0.15 means classic, literal commercial scenes only. Do not add ironic, humorous, or out-of-season twists."
      : lock
        ? "Keep the same subject and role in every scene. Vary the action, setting, mood, and angle. Do not repeat an angle already used."
        : `Mix about ${Math.round((1 - share) * 100)}% classic commercial scenes with about ${Math.round(share * 100)}% bold, quirky, ironic, humorous, paradoxical, and out-of-context stock concepts for this exact theme. Unexpected occupations, the wrong season, a paradoxical location, burnout, and visual gags are allowed. Do not repeat an angle already used.`;
  return `Return JSON only. No markdown. {"scenes":["one sentence","another sentence"]}
Every scene is one coherent commercial microstock picture about the requested theme.
Every scene must contain the exact theme words given by the user.
${medium}
${varietyLine}
${lock}
Do not repeat a scene listed as already used.
${rules}`.replace(/\n{3,}/g, "\n").trim();
}

function takeDistinct(scenes: readonly string[], count: number, variety: number, theme: string, avoid: readonly string[]): string[] {
  const chosen: string[] = [];
  const accepted = avoid.map((scene) => conceptOf(scene, [theme]));
  const seen = new Set(avoid.map((scene) => scene.trim().toLowerCase()).filter(Boolean));
  for (const scene of scenes) {
    if (chosen.length >= count) break;
    const text = scene.trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    const concept = conceptOf(text, [theme]);
    if (accepted.some((previous) => conceptsConflict(previous, concept, variety))) continue;
    chosen.push(text);
    seen.add(key);
    accepted.push(concept);
  }
  return chosen;
}

/**
 * Asks OpenRouter for distinct commercial scenes about the theme.
 * A full, distinct model list is used as-is. The local bank only fills gaps.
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
  const lock = coreSubject(input.brief);
  const subject = lock || themeEn;
  const rules = input.creative ? creativeRules(input.creative, subject).join(" ") : "";
  const direction = input.brief.notes.map((note) => note.trim()).filter(Boolean).join(" ");
  const remembered = rememberedScenes(subject);
  const avoided = [...remembered, ...(input.avoid ?? [])].map((scene) => scene.trim()).filter(Boolean).slice(-60);
  const drafts: string[] = [];
  if (direction && direction.toLowerCase() !== themeEn.toLowerCase()) drafts.push(`${subject}. ${direction}`);

  if (openRouterConfigured() && input.count > 0) {
    try {
      const text = await chatTextFailover({
        models: [SCENE_PLAN_MODEL, ...VISION_MODEL_CHAIN],
        temperature: sceneTemperature(variety),
        timeoutMs: 45_000,
        system: scenePlannerSystem(variety, input.creative, lock),
        user: `Theme words that must appear in every scene: ${subject}
Theme label: ${themeIt}
Mandatory subject and role, repeat it exactly in every scene: ${lock || subject}
Variety: ${variety}
How many scenes: ${input.count}
Optional direction, ignored when empty: ${direction || "none"}
Creative rules: ${rules || "none"}
Already used angles, do not repeat: ${avoided.length > 0 ? avoided.join(" | ") : "none"}`,
      });
      drafts.push(...readScenes(text).map((scene) => (lock ? enforceSubject(scene, lock) : scene)));
    } catch (error) {
      if (isOpenRouterCreditError(error)) throw error;
    }
  }

  const distinct = takeDistinct(drafts, input.count, variety, subject, avoided);
  const scenes =
    distinct.length >= input.count
      ? distinct.slice(0, input.count)
      : assembleThemeScenes({
          themeEn: subject,
          drafts: distinct,
          count: input.count,
          variety,
          avoid: avoided,
          subjectLock: lock || undefined,
        });
  rememberScenes(subject, scenes);
  return scenes;
}
