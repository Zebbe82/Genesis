import fs from "node:fs";
import path from "node:path";
import { conceptOf, conceptsConflict } from "./concepts";
import { creativeRules, stripPhotoLanguage, type CreativeControls } from "./creative";
import { dataDir } from "./db";
import { chatTextFailover, extractJson, isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import { assembleThemeScenes, enforceSubject, includeSanta, isArchitectureSceneTheme, sceneFitsTheme, twistShare } from "./theme-scenes";
import { coreSubject } from "./themes";
import { peopleVariationGuidance } from "./people-variety";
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
      ? "Scenes will become 2D flat vector digital illustrations. Do not mention a camera, a lens, a photograph, photographic lighting, depth of field, or a DSLR. Describe only the visible subject and action; the app adds the medium."
      : style === "render3d"
        ? "Scenes will become 3D stylized studio renders. Do not mention a camera, a lens, or a photograph. Describe only the visible subject and action; the app adds the medium."
        : "Describe a visible subject, one action and an essential setting. The app adds photographic style, light and composition.";
  const share = twistShare(variety);
  const lock = roleLockLine(subject, variety);
  const varietyLine =
    variety <= 0.15
      ? "Classic variety: distinct authentic scenes and iconic subjects of this category. No absurd or humorous twists."
      : variety < 0.5
        ? "Varied commercial stock: broaden the category's subjects, materials, activities and settings. Keep situations realistic."
        : variety < 0.85
          ? `Creative variety: about ${Math.round(share * 100)}% playful, ironic or humorous situations; the rest classic. The category's subject remains the protagonist.`
          : `Weird / Paradox: about ${Math.round(share * 100)}% absurd, surreal, paradoxical or humorous situations; the rest classic. Swap scale, roles or expectations around the category's subject. Impossible concepts are welcome; depicted objects must remain structurally coherent. Never replace the category with a random everyday activity.`;
  return `Return JSON only. No markdown. {"scenes":["one sentence","another sentence"]}
Every scene is one coherent commercial microstock picture about the requested theme.
Write each scene in English, one sentence of at most 28 words. No preambles, explanations, quality checklists or repeated style instructions.
The category must be recognizable from the visible main subject without reading a caption. Start with that subject, not a generic person or room.
Use concrete category-specific objects, people or actions. Saying "for this occasion", "about this topic" or "this is a coherent scene" does not make an unrelated scene relevant.
If the category is removed from the sentence and the picture remains an ordinary unrelated activity, rewrite the idea.
${medium}
${varietyLine}
${style === "illustration" && variety >= 0.85 ? "Use one clear visual paradox in each surreal scene, such as a single scale, setting, or role reversal. Keep the surrounding layout, physical supports and character actions easy to read. Omit a second twist or incidental gimmicks." : ""}
${style === "illustration" && isArchitectureSceneTheme(subject) ? "Present the interior itself as the main subject, with a readable wall, floor, stairway or window layout. When people are requested, show them naturally using the space and keep enough of the room in view to recognize its design." : ""}
${lock}
Do not repeat a scene listed as already used.
Iconic stock subjects are welcome. Create variety through different main subjects, actions, materials, settings and visual jokes, not decorative padding.
${/\bchristmas\b/i.test(subject) ? "Christmas: mix decorated trees, baubles, wreaths, nativity scenes, gingerbread, gifts, markets and Santa Claus. Include Santa Claus in some scenes when people are allowed; use Santa ornaments when No People is requested. Christmas must be the main visible subject. A woman cooking a normal meal 'for Christmas' is off-theme. Creative example: Santa Claus untangling fairy lights around his boots. Paradox example: reindeer seated at Christmas dinner while Santa Claus serves carrots. Use these humorous examples only at the appropriate variety level." : ""}
${rules}`.replace(/\n{3,}/g, "\n").trim();
}

function takeDistinct(scenes: readonly string[], count: number, variety: number, theme: string, avoid: readonly string[]): string[] {
  const chosen: string[] = [];
  const accepted = avoid.map((scene) => conceptOf(scene, [theme]));
  const seen = new Set(avoid.map((scene) => scene.trim().toLowerCase()).filter(Boolean));
  for (const scene of scenes) {
    if (chosen.length >= count) break;
    const text = scene.trim();
    if (!text || text.split(/\s+/).length > Math.max(32, theme.split(/\s+/).length + 12) || !sceneFitsTheme(text, theme)) continue;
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
  signal?: AbortSignal;
}): Promise<string[]> {
  input.signal?.throwIfAborted();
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

  if (openRouterConfigured() && input.count > 0) {
    const style = input.creative?.visualStyle;
    const clean = (scene: string) => {
      // Check the model's actual idea before a subject prefix could disguise drift.
      if (!sceneFitsTheme(scene, subject) || scene.split(/\s+/).length > Math.max(32, subject.split(/\s+/).length + 12)) return "";
      const locked = lock ? enforceSubject(scene, lock) : scene;
      return style === "illustration" || style === "render3d" ? stripPhotoLanguage(locked) : locked;
    };
    const share = Math.max(1, Math.ceil(input.count / SCENE_WRITER_MODELS.length));
    const seed = Math.random().toString(36).slice(2, 10);
    const angles = [
      "different iconic subjects within this category",
      "different category-specific materials",
      "different actions directly involving the main subject",
      "different settings that make this category immediately visible",
      "a detail of a recognizable category-specific object",
      "an arrangement of the category's characteristic objects",
      "a different scale or role, only if the variety level allows it",
      "a different interaction involving the category's main subject",
    ]
      .sort(() => Math.random() - 0.5)
      .slice(0, 4);
    const user = `Visible main subject / category: ${subject}
Theme label: ${themeIt}
Mandatory subject and role: ${lock || subject}
Variety: ${variety}
How many scenes: ${share}
Creative seed ${seed}. Explore these fresh angles: ${angles.join(", ")}.
Write at most 28 words per scene. Keep the category visually obvious, not merely named.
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
            signal: input.signal,
            system: scenePlannerSystem(variety, input.creative, subject),
            user: [user, peopleVariationGuidance(input.creative)].filter(Boolean).join("\n"),
          }),
        ),
      );
      input.signal?.throwIfAborted();
      const credit = settled.find((item) => item.status === "rejected" && isOpenRouterCreditError(item.reason));
      if (credit?.status === "rejected") throw credit.reason;
      drafts.push(
        ...interleaveScenes(
          settled.map((item) => (item.status === "fulfilled" ? readScenes(item.value).map(clean) : [])),
        ),
      );
    } catch (error) {
      input.signal?.throwIfAborted();
      if (isOpenRouterCreditError(error)) throw error;
    }
  }

  const distinct = takeDistinct(drafts, input.count, variety, subject, avoided);
  const selected =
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
  const scenes = includeSanta(selected, subject, input.count, avoided);
  rememberScenes(subject, scenes);
  return scenes;
}
