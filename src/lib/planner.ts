import { apportion } from "./apportion";
import { constraintSentences } from "./brief";
import { conceptFromKey, conceptKey, conceptOf, conceptsConflict, type Concept } from "./concepts";
import {
  creativeCamera,
  creativeStyle,
  graphicComposition,
  peopleClause,
  peopleSafeScene,
  stripPhotoLanguage,
  styleLead,
  copyClause,
  type CreativeControls,
} from "./creative";
import { getModel, previewRatio } from "./models";
import { assembleThemeScenes, enforceSubject, sceneFitsTheme, scenesForTheme } from "./theme-scenes";
import { coreSubject } from "./themes";
import { peopleAutoFraming, peopleFramingDecks } from "./people-variety";
import { backgroundClause, resolveBackground } from "./background";
import type { Brief, PlannedPrompt, Style } from "./types";

export type Axes = {
  subjects: string[];
  settings: string[];
  framings: string[];
  lights: string[];
};

const DEFAULT_FRAMINGS = [
  "wide environmental framing",
  "medium framing",
  "close detail framing",
  "overhead framing",
  "low-angle framing",
  "off-center framing",
];

const DEFAULT_LIGHTS = [
  "soft morning light",
  "warm afternoon light",
  "cool overcast light",
  "window light",
  "blue hour",
  "soft diffused studio light",
];

export function localAxes(themeEn: string): Axes {
  const scenes = scenesForTheme(themeEn);
  return {
    subjects: scenes.map((item) => item.scene),
    settings: scenes.map((item) => item.scene),
    framings: DEFAULT_FRAMINGS,
    lights: DEFAULT_LIGHTS,
  };
}

function spread(entries: { key: string; count: number }[]): string[] {
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const state = entries.map((entry) => ({ ...entry, used: 0 }));
  const sequence: string[] = [];

  for (let step = 0; step < total; step += 1) {
    let best = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < state.length; index += 1) {
      if (state[index].used >= state[index].count) continue;
      const score = ((step + 1) * state[index].count) / total - state[index].used;
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    }
    state[best].used += 1;
    sequence.push(state[best].key);
  }

  return sequence;
}

function pick<T>(items: readonly T[], index: number): T {
  return items[index % items.length]!;
}

export function clampVariety(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

/** Prompts in lot order, without a near-duplicate concept when variety is above 0. */
export function distinctPrompts(plan: PlannedPrompt[]): PlannedPrompt[] {
  const variety = plan.find((slot) => typeof slot.variety === "number")?.variety ?? 0;
  if (!(variety > 0)) return [...plan];

  const accepted: Concept[] = [];
  const framingCounts = new Map<string, number>();
  const framings = new Set(
    plan.map((slot) => slot.framing).filter((item): item is string => Boolean(item)),
  );
  const chosen: PlannedPrompt[] = [];

  for (const slot of plan) {
    const concept = slot.conceptKey ? conceptFromKey(slot.conceptKey) : conceptOf(slot.prompt);
    if (accepted.some((previous) => conceptsConflict(previous, concept, variety))) continue;
    if (variety >= 0.75 && slot.framing && framings.size > 1) {
      const unused = [...framings].some((item) => (framingCounts.get(item) ?? 0) === 0);
      if ((framingCounts.get(slot.framing) ?? 0) > 0 && unused) continue;
    }
    chosen.push(slot);
    accepted.push(concept);
    if (slot.framing) framingCounts.set(slot.framing, (framingCounts.get(slot.framing) ?? 0) + 1);
  }
  return chosen;
}

/** Next prompt. `advanced` is how many prompts already produced a keep, not how many images were kept. */
export function promptForKeptCount(
  plan: PlannedPrompt[],
  advanced: number,
): PlannedPrompt | undefined {
  if (!Number.isInteger(advanced) || advanced < 0) return undefined;
  return distinctPrompts(plan)[advanced];
}

export function buildPlan(options: {
  brief: Brief;
  modelId: string;
  safetyCap: number;
  /** Complete on-theme scenes. When omitted, the local theme bank is used. */
  scenes?: readonly string[];
  /** 0 stays on the first scene. 1 uses the full on-theme bank. Price is untouched. */
  variety?: number;
  creative?: CreativeControls;
  /** Continue a plan that already has this many prompts. */
  startIndex?: number;
  /** When set, every slot uses this sentence instead of a varied scene bank. */
  directText?: string;
}): PlannedPrompt[] {
  const model = getModel(options.modelId);
  if (!model) throw new Error("Unknown model");
  const brief = options.brief;
  const variety = clampVariety(options.variety ?? 1);
  const theme = brief.themeEn.trim() || brief.themeIt.trim() || "the subject";
  const lock = coreSubject(brief);
  const bankTheme = lock || theme;
  const provided = (options.scenes ?? []).filter((scene) => sceneFitsTheme(scene, bankTheme))
    .map((scene) => (lock ? enforceSubject(scene.trim(), lock) : scene.trim())).filter(Boolean);
  const needed = options.safetyCap;
  const scenes =
    !options.directText && provided.length >= needed && needed > 0
      ? provided.slice(0, needed)
      : assembleThemeScenes({
          themeEn: bankTheme,
          drafts: provided,
          count: needed,
          variety,
          subjectLock: lock || undefined,
        });

  const [photoCount] = apportion(
    [brief.photoCount, brief.illustrationCount],
    options.safetyCap,
  );
  const styles = spread([
    { key: "photo", count: photoCount },
    { key: "illustration", count: options.safetyCap - photoCount },
  ]) as Style[];

  const ratioCounts = apportion(
    brief.ratios.map((item) => item.count),
    options.safetyCap,
  );
  const ratios = spread(
    brief.ratios.map((item, index) => ({
      key: item.ratio,
      count: ratioCounts[index] ?? 0,
    })),
  );

  const plan: PlannedPrompt[] = [];
  const peopleDecks = peopleFramingDecks();
  const startIndex = Math.max(0, Math.floor(options.startIndex ?? 0));
  const total = options.directText
    ? options.safetyCap
    : Math.min(options.safetyCap, Math.max(1, scenes.length));

  for (let offset = 0; offset < total; offset += 1) {
    const index = startIndex + offset;
    const creative = options.creative;
    const style: Style = creative ? creativeStyle(creative) : (styles[offset] ?? "photo");
    const requestedRatio = ratios[offset] ?? brief.ratios[0]?.ratio ?? "3:2";
    const choice = previewRatio(options.modelId, requestedRatio);
    const rawScene = options.directText
      ? options.directText
      : (scenes[offset] ?? scenes[0] ?? `A scene about ${theme}`);
    const illustrated = creative
      ? creative.visualStyle === "illustration" || creative.visualStyle === "render3d"
      : style === "illustration" || style === "render3d";
    const safeScene = creative ? peopleSafeScene(rawScene, creative.people, bankTheme) : rawScene;
    const scene = illustrated && !options.directText ? stripPhotoLanguage(safeScene) : safeScene;
    const subjectBlob = `${bankTheme} ${brief.notes.join(" ")} ${options.directText ?? ""} ${scene}`;
    const shot = creative ? creativeCamera(creative, index, subjectBlob) : null;
    const peopleShot = creative ? peopleAutoFraming(scene, creative, index, peopleDecks) : null;
    const framing = peopleShot?.framing ?? (shot ? shot.framing : pick(DEFAULT_FRAMINGS, index));
    const light = shot ? shot.light : pick(DEFAULT_LIGHTS, index);
    const lead = styleLead(creative?.visualStyle ?? style);
    const body = scene;
    const background = resolveBackground(creative?.background ?? "scene", scene, theme, Math.random, Boolean(options.directText) || brief.notes.length > 0);
    const backdrop = backgroundClause(background);
    const constraints = constraintSentences(brief, choice.crop, choice.requested);
    const direction = brief.notes.map((note) => note.trim()).filter(Boolean).join(" ");
    const directionLine =
      !options.directText && direction && direction.toLowerCase() !== bankTheme.toLowerCase() && !body.toLowerCase().includes(direction.toLowerCase())
        ? direction
        : "";
    const composition = illustrated
      ? creative ? graphicComposition(creative, index) : framing.replace(/framing/g, "composition")
      : peopleShot?.alreadyInScene ? "" : framing;
    const color = creative?.lighting && creative.lighting !== "auto"
      ? ({ golden: "Warm golden palette.", neon: "Neon accents.", dramatic: "Bold color contrast.", soft: "Soft colors.", studio: "Clean studio shading." })[creative.lighting]
      : "";
    const variable = [
      ...(options.directText ? [body, lead] : [lead, body]),
      composition,
      background === "white" ? illustrated ? "Even, flat studio lighting" : "Even, shadowless studio lighting" : illustrated ? color : light,
      (background === "white" || background === "black") && !/\bcutout\b/i.test(scene) ? "Cutout subject" : "",
      backdrop && !(background === "white" ? /\bwhite(?:,? shadowless)? background\b/i : /\bblack background\b/i).test(scene) ? backdrop : "",
      constraints,
      directionLine,
      creative ? peopleClause(creative.people) : "",
      creative && !brief.centralCopyspace ? copyClause(creative.copySpace) : "",
    ].filter(Boolean).map((part) => `${part.trim().replace(/[.]+$/g, "")}.`).join(" ").replace(/\s+/g, " ").trim();
    plan.push({
      index,
      style,
      requestedRatio: choice.requested,
      generateRatio: choice.generated,
      crop: choice.crop,
      far: choice.far,
      prompt: variable,
      background,
      conceptKey: conceptKey(conceptOf(body, [bankTheme])),
      variety,
      framing,
      scene: body,
    });
  }

  return plan;
}
