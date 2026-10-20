import { apportion } from "./apportion";
import { constraintSentences } from "./brief";
import {
  conceptFromKey,
  conceptKey,
  conceptOf,
  conceptsConflict,
  fallbackSubject,
  type Concept,
} from "./concepts";
import { getModel, previewRatio } from "./models";
import type { Brief, PlannedPrompt, Style } from "./types";

export type Axes = {
  subjects: string[];
  settings: string[];
  framings: string[];
  lights: string[];
};

const PHOTO_TREATMENTS = [
  "documentary stock photograph",
  "lifestyle stock photograph",
  "still-life stock photograph",
  "environmental stock photograph",
  "natural-light product photograph",
];

const ILLUSTRATION_TREATMENTS = [
  "gouache illustration",
  "flat graphic illustration",
  "colored pencil illustration",
  "watercolor illustration",
  "editorial ink-and-wash illustration",
  "paper-cut illustration",
  "linocut-inspired illustration",
  "soft painted illustration",
];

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

const DEFAULT_SETTINGS = [
  "a lived-in interior",
  "an outdoor seasonal landscape",
  "a quiet street",
  "a wooden table",
  "a bright studio backdrop",
  "a workshop or market",
  "a window ledge",
  "a park or garden",
];

const FALLBACK_SCAN = 4000;

const ACCENTS = [
  "deep red accent",
  "forest green accent",
  "ochre accent",
  "slate blue accent",
  "cream and charcoal",
  "copper accent",
];

export function localAxes(themeEn: string): Axes {
  const theme = themeEn.trim() || "the subject";
  return {
    subjects: [
      `a clear hero view of ${theme}`,
      `a quiet detail of ${theme}`,
      `an environmental story about ${theme}`,
      `a tabletop arrangement of ${theme}`,
      `a seasonal outdoor moment of ${theme}`,
      `a clean studio setup featuring ${theme}`,
      `an interior backdrop built around ${theme}`,
      `textures and materials that suggest ${theme}`,
      `a solitary object that stands for ${theme}`,
      `a workplace or market connected to ${theme}`,
      `a wide establishing scene of ${theme}`,
      `a small narrative moment about ${theme}`,
    ],
    settings: DEFAULT_SETTINGS,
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

function variableText(
  brief: Brief,
  axes: Axes,
  style: Style,
  index: number,
  salt: number,
): string {
  const pointer = index + salt * 17;
  const subject = pick(axes.subjects, pointer);
  const setting = pick(axes.settings, pointer * 3 + 1);
  const framing = pick(axes.framings, pointer * 5 + 2);
  const light = pick(axes.lights, pointer * 7 + 3);
  const accent = pick(ACCENTS, pointer);
  const treatments = style === "photo" ? PHOTO_TREATMENTS : ILLUSTRATION_TREATMENTS;
  const treatment = pick(treatments, pointer * 2);
  const people =
    pointer % 3 === 1
      ? "Include one adult seen from the side or from behind, hands not featured."
      : "No people in the frame.";
  const lead =
    style === "photo"
      ? `Photorealistic ${treatment} of ${subject}, set in ${setting}.`
      : `${treatment[0]?.toUpperCase()}${treatment.slice(1)} of ${subject}, set in ${setting}. Original microstock illustration, not a photograph.`;

  return `${lead} ${framing}, ${light}. Color note: ${accent}. ${people}`;
}

export function clampVariety(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

function narrowAxis(items: string[], variety: number): string[] {
  const count = Math.max(1, Math.round(1 + (items.length - 1) * variety));
  return items.slice(0, count);
}

function renderScene(
  style: Style,
  subject: string,
  setting: string,
  framing: string,
  light: string,
  accent: string,
  treatment: string,
  people: string,
): string {
  const lead =
    style === "photo"
      ? `Photorealistic ${treatment} of ${subject}, set in ${setting}.`
      : `${treatment[0]?.toUpperCase()}${treatment.slice(1)} of ${subject}, set in ${setting}. Original microstock illustration, not a photograph.`;
  return `${lead} ${framing}, ${light}. Color note: ${accent}. ${people}`;
}

function chooseSpread(pool: string[], used: Map<string, number>, variety: number): string {
  if (pool.length === 0) return "";
  if (variety >= 0.75) {
    const unused = pool.find((item) => !used.has(item));
    if (unused) return unused;
  }
  let best = pool[0]!;
  let bestCount = used.get(best) ?? 0;
  for (const item of pool) {
    const count = used.get(item) ?? 0;
    if (count < bestCount) {
      best = item;
      bestCount = count;
    }
  }
  return best;
}

function peopleLine(index: number): string {
  return index % 3 === 1
    ? "Include one adult seen from the side or from behind, hands not featured."
    : "No people in the frame.";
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
  axes?: Axes;
  /** 0 keeps subjects, light, and angles similar. 1 uses the full spread. Price is untouched. */
  variety?: number;
}): PlannedPrompt[] {
  const model = getModel(options.modelId);
  if (!model) throw new Error("Modello sconosciuto");
  const brief = options.brief;
  const axes = options.axes ?? localAxes(brief.themeEn);
  const variety = clampVariety(options.variety ?? 1);
  const safeAxes: Axes = {
    subjects: narrowAxis(
      axes.subjects.length > 0 ? axes.subjects : localAxes(brief.themeEn).subjects,
      variety,
    ),
    settings: narrowAxis(
      axes.settings.length > 0 ? axes.settings : DEFAULT_SETTINGS,
      variety,
    ),
    framings: narrowAxis(
      axes.framings.length > 0 ? axes.framings : DEFAULT_FRAMINGS,
      variety,
    ),
    lights: narrowAxis(axes.lights.length > 0 ? axes.lights : DEFAULT_LIGHTS, variety),
  };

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

  if (variety <= 0) {
    for (let index = 0; index < options.safetyCap; index += 1) {
      const style = styles[index] ?? "photo";
      const requestedRatio = ratios[index] ?? brief.ratios[0]?.ratio ?? "3:2";
      const choice = previewRatio(options.modelId, requestedRatio);
      const variable = variableText(brief, safeAxes, style, index, 0);
      const constraints = constraintSentences(brief, choice.crop, choice.requested);
      const subject = safeAxes.subjects[0] ?? brief.themeEn;
      plan.push({
        index,
        style,
        requestedRatio: choice.requested,
        generateRatio: choice.generated,
        crop: choice.crop,
        far: choice.far,
        prompt: `${variable} ${constraints}`,
        conceptKey: conceptKey(conceptOf(subject, [brief.themeEn])),
        variety,
        framing: safeAxes.framings[0],
      });
    }
    return plan;
  }

  const accepted: Concept[] = [];
  const usedPrompts = new Set<string>();
  const framingUse = new Map<string, number>();
  const settingUse = new Map<string, number>();
  let fallbackCursor = 0;

  for (let index = 0; index < options.safetyCap; index += 1) {
    const style = styles[index] ?? "photo";
    const requestedRatio = ratios[index] ?? brief.ratios[0]?.ratio ?? "3:2";
    const choice = previewRatio(options.modelId, requestedRatio);
    const framing = chooseSpread(safeAxes.framings, framingUse, variety);
    const setting = chooseSpread(safeAxes.settings, settingUse, variety);
    const light = pick(safeAxes.lights, index);
    const accent = pick(ACCENTS, index);
    const treatments = style === "photo" ? PHOTO_TREATMENTS : ILLUSTRATION_TREATMENTS;
    const treatment = pick(treatments, index);
    const people = peopleLine(index);

    let subject = "";
    let concept: Concept | null = null;
    for (const candidate of safeAxes.subjects) {
      const next = conceptOf(candidate, [brief.themeEn]);
      if (accepted.some((previous) => conceptsConflict(previous, next, variety))) continue;
      subject = candidate;
      concept = next;
      break;
    }
    if (!concept) {
      while (fallbackCursor < FALLBACK_SCAN) {
        const candidate = fallbackSubject(fallbackCursor);
        fallbackCursor += 1;
        if (!candidate) break;
        const next = conceptOf(candidate, [brief.themeEn]);
        if (accepted.some((previous) => conceptsConflict(previous, next, variety))) continue;
        subject = candidate;
        concept = next;
        break;
      }
    }

    let duplicate = false;
    if (!concept) {
      duplicate = true;
      subject = `a lantern reference plate ${index + 1}`;
      concept = accepted[0] ?? conceptOf(subject, [brief.themeEn]);
    }

    let variable = renderScene(style, subject, setting, framing, light, accent, treatment, people);
    if (duplicate || usedPrompts.has(variable)) {
      variable = `${variable} Reference plate ${index + 1}.`;
    }
    usedPrompts.add(variable);
    if (!duplicate) accepted.push(concept);
    if (framing) framingUse.set(framing, (framingUse.get(framing) ?? 0) + 1);
    if (setting) settingUse.set(setting, (settingUse.get(setting) ?? 0) + 1);

    const constraints = constraintSentences(brief, choice.crop, choice.requested);
    plan.push({
      index,
      style,
      requestedRatio: choice.requested,
      generateRatio: choice.generated,
      crop: choice.crop,
      far: choice.far,
      prompt: `${variable} ${constraints}`,
      conceptKey: conceptKey(concept),
      variety,
      framing,
    });
  }

  return plan;
}
