import fs from "node:fs";
import path from "node:path";
import { conceptOf, conceptsConflict } from "./concepts";
import { creativeRules, stripPhotoLanguage, type CreativeControls } from "./creative";
import { dataDir } from "./db";
import { chatTextFailover, extractJson, isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import { assembleThemeScenes, enforceSubject, twistShare } from "./theme-scenes";
import { coreSubject } from "./themes";
import type { Brief } from "./types";

/** Fast text model kept as the last scene-writer fallback. Image models are not used here. */
export const SCENE_PLAN_MODEL = "google/gemini-3.1-flash-lite";

/** Parallel scene writers. Each batch interleaves their sentences. */
export const SCENE_WRITER_MODELS = [
  "google/gemini-3.8-flash",
  "openai/gpt-5.6-luna",
  "qwen/qwen3-vl-235b-a22b-instruct",
  "openai/gpt-5.4-mini",
] as const;

export const SCENE_WRITER_FALLBACKS = [
  "anthropic/claude-haiku-5.5",
  "google/gemini-3.1-flash-lite",
] as const;

const ACTOR_WORD =
  /\b(cats?|kittens?|dogs?|puppies|people|persons?|men|man|women|woman|children|child|babies|baby|animals?)\b/i;

/** How many new scenes to ask for at a time so a 500-image batch does not plan everything up front. */
export const SCENE_CHUNK = 30;

/** At or below this, a custom theme is used as the scene text instead of being expanded. */
export const DIRECT_VARIETY = 0.15;

const SCENE_MEMORY_LIMIT = 300;

const sceneMemory: { theme: string; scene: string }[] = [];
let memoryLoaded = false;

function memoryFile(): string {
  return path.join(dataDir(), "scene-memory.json");
}

function loadSceneMemory(): void {
  if (memoryLoaded) return;
  memoryLoaded = true;
  try {
    const parsed = JSON.parse(fs.readFileSync(memoryFile(), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const theme = "theme" in item && typeof item.theme === "string" ? item.theme : "";
      const scene = "scene" in item && typeof item.scene === "string" ? item.scene : "";
      if (theme && scene) sceneMemory.push({ theme, scene });
    }
    while (sceneMemory.length > SCENE_MEMORY_LIMIT) sceneMemory.shift();
  } catch {
    // A missing file is a fresh install.
  }
}

function saveSceneMemory(): void {
  try {
    const file = memoryFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(sceneMemory));
  } catch (error) {
    console.error("scene memory", error);
  }
}

/** Recent scene lines for one theme, oldest first. */
export function rememberedScenes(theme: string, limit = 40): string[] {
  loadSceneMemory();
  const key = theme.trim().toLowerCase();
  if (!key) return [];
  return sceneMemory
    .filter((item) => item.theme === key)
    .map((item) => item.scene)
    .slice(-limit);
}

/** Remembers scenes so the next batch on this theme can avoid them. */
export function rememberScenes(theme: string, scenes: readonly string[]): void {
  loadSceneMemory();
  const key = theme.trim().toLowerCase();
  if (!key) return;
  for (const scene of scenes) {
    const text = scene.trim();
    if (!text) continue;
    sceneMemory.push({ theme: key, scene: text });
  }
  while (sceneMemory.length > SCENE_MEMORY_LIMIT) sceneMemory.shift();
  saveSceneMemory();
}

export function clearSceneMemory(): void {
  loadSceneMemory();
  sceneMemory.length = 0;
  saveSceneMemory();
}

/** Classic and Varied stay at 0.75. Weird rises to 0.9. */
export function sceneTemperature(variety: number): number {
  const span = Math.min(1, Math.max(0, Number.isFinite(variety) ? variety : 1));
  return Math.round((0.75 + span * 0.15) * 100) / 100;
}

/**
 * A custom theme at classic variety keeps the author's sentence.
 * Every other setting, including Classic and Varied catalog themes, gets a fresh plan.
 */
export function usesExactPrompt(brief: { notes?: readonly string[]; themeEn?: string }, variety: number): boolean {
  if (!(variety <= DIRECT_VARIETY)) return false;
  const notes = (brief.notes ?? []).map((note) => note.trim()).filter(Boolean).join(" ");
  const theme = (brief.themeEn ?? "").trim();
  return Boolean(notes) && theme.toLowerCase() === notes.toLowerCase();
}

export function shouldPlanFreshScenes(variety: number, exactPrompt = false): boolean {
  if (exactPrompt) return false;
  return Number.isFinite(variety) && variety >= 0;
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

function roleLockLine(subject: string, variety: number): string {
  const role = subject.trim();
  if (!role) return "";
  const actor = role.match(ACTOR_WORD)?.[0];
  const playful = variety >= 0.5;
  if (/\bchef\b/i.test(role)) {
    const cooking = actor
      ? `The ${actor} must be visibly present in every scene as the chef, actively cooking or interacting with pans, utensils, or ingredients. Never show a plate of food, a dish, or a kitchen without the ${actor}. Do not replace the ${actor} with a standalone human chef or a plate of food.`
      : playful
        ? "Variety must come from the culinary action, dish, kitchen, mood, and angle."
        : "Vary the dish, kitchen, angle, and light. Keep every scene a normal commercial picture of this chef.";
    return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. ${cooking} Never change "chef" into "biker", "DJ", or an unrelated profession.`;
  }
  if (!playful) {
    return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. Each scene is a distinct realistic picture. Vary the angle, setting, and action. Do not add a comical predicament or an unrelated object.`;
  }
  if (variety < 0.85) {
    return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. Playful or humorous situations are allowed when this subject stays obvious. Never change that role into a different profession such as a biker, DJ, mechanic, or rockstar.`;
  }
  return `The user's subject and role are mandatory in every single scene: "${role}". Every scene must depict that exact subject and role. Weird, paradoxical, and humorous situations are allowed. Objects stay physically supported and structurally coherent. Never change that role into a different profession such as a biker, DJ, mechanic, or rockstar.`;
}

/** Round-robin mix so one model's voice cannot fill the whole batch. */
export function interleaveScenes(groups: readonly (readonly string[])[]): string[] {
  const lists = groups.map((group) => group.filter((scene) => scene.trim()));
  const longest = lists.reduce((max, list) => Math.max(max, list.length), 0);
  const mixed: string[] = [];
  for (let index = 0; index < longest; index += 1) {
    for (const list of lists) {
      const line = list[index];
      if (line) mixed.push(line);
    }
  }
  return mixed;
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
  const lock = roleLockLine(subject, variety);
  const varietyLine =
    variety <= 0.15
      ? "Classic variety. Every scene is a different authentic commercial picture of this exact theme. Vary the dish, angle, setting, light, and subject so the batch is not one repeated sentence. Zero weird, paradoxical, ironic, or out-of-context twists."
      : variety < 0.5
        ? "Varied commercial stock. Use a broader range of realistic settings, activities, and compositions. Every scene stays normal and plausible. No weird, paradoxical, or out-of-context twists. Each scene is distinct."
        : variety < 0.85
          ? `Creative variety. Mix about ${Math.round((1 - share) * 100)}% classic commercial scenes with about ${Math.round(share * 100)}% playful, ironic, or humorous situations that are still clearly this theme. Do not replace the theme with an unrelated subject.`
          : `Weird and paradoxical variety is requested. About ${Math.round(share * 100)}% of scenes may be bold, humorous, ironic, and out of context. Objects must stay physically supported and structurally coherent. The theme must still be recognizable.`;
  return `Return JSON only. No markdown. {"scenes":["one sentence","another sentence"]}
Every scene is one coherent commercial microstock picture about the requested theme.
Every scene must be visually recognizable as the theme, and must contain the theme words because the picture is actually about them.
${medium}
${varietyLine}
${lock}
Do not repeat a scene listed as already used.
Never reuse worn-out stock clichés such as gingerbread cookies on a tray, a wreath on a front door, or a generic snowy cabin. Invent a fresh commercial scene with a different location, action, profession, generation, light, and camera angle.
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
    const style = input.creative?.visualStyle;
    const clean = (scene: string) => {
      const locked = lock ? enforceSubject(scene, lock) : scene;
      return style === "illustration" || style === "render3d" ? stripPhotoLanguage(locked) : locked;
    };
    const share = Math.max(1, Math.ceil(input.count / SCENE_WRITER_MODELS.length));
    const seed = Math.random().toString(36).slice(2, 10);
    const angles = [
      "a working profession",
      "a different generation",
      "an unusual room or street",
      "a specific time of day",
      "a close tool or material",
      "a wide public place",
      "a quiet private moment",
      "a seasonal errand",
    ]
      .sort(() => Math.random() - 0.5)
      .slice(0, 4);
    const user = `Theme words that must appear in every scene: ${subject}
Theme label: ${themeIt}
Mandatory subject and role, repeat it exactly in every scene: ${lock || subject}
Variety: ${variety}
How many scenes: ${share}
Creative seed ${seed}. Explore these fresh angles: ${angles.join(", ")}.
Never repeat worn-out stock clichés: gingerbread cookies on a tray, a wreath hung on a front door, or a generic snowy cabin.
Optional direction, ignored when empty: ${direction || "none"}
Creative rules: ${rules || "none"}
Already used angles, do not repeat: ${avoided.length > 0 ? avoided.join(" | ") : "none"}`;
    try {
      const settled = await Promise.allSettled(
        SCENE_WRITER_MODELS.map((model) =>
          chatTextFailover({
            models: [model, ...SCENE_WRITER_FALLBACKS],
            temperature: sceneTemperature(variety),
            timeoutMs: 45_000,
            system: scenePlannerSystem(variety, input.creative, subject),
            user,
          }),
        ),
      );
      const credit = settled.find((item) => item.status === "rejected" && isOpenRouterCreditError(item.reason));
      if (credit?.status === "rejected") throw credit.reason;
      drafts.push(
        ...interleaveScenes(
          settled.map((item) => (item.status === "fulfilled" ? readScenes(item.value).map(clean) : [])),
        ),
      );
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
