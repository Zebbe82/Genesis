import { conceptOf, conceptsConflict, type Concept } from "./concepts";

export type ThemeScene = {
  scene: string;
  framing: string;
};

const FRAMINGS = [
  "wide environmental framing",
  "medium framing",
  "close detail framing",
  "overhead framing",
  "low-angle framing",
  "off-center framing",
] as const;

/**
 * Complete Christmas scenes. Each sentence names Christmas and stays one coherent moment.
 * No detached prop is dropped into an unrelated room.
 */
const CHRISTMAS_SCENES = [
  "Gift wrapping with a red ribbon on the carpet beside a Christmas tree",
  "A Christmas dinner toast around a candlelit table, every place setting fully in frame",
  "A florist tying pine and red berries into Christmas bouquets at a market stall",
  "A hotel concierge handing a wrapped Christmas parcel across a marble desk",
  "A choir rehearsing Christmas carols under warm stage lights",
  "A Christmas market stall with handmade decorations and warm bulbs",
  "Hot cocoa and marshmallows beside a Christmas fireplace",
  "A festive Christmas table centerpiece with candles and pine",
  "Christmas stockings hanging on a mantel",
  "Christmas presents being opened on the floor, ribbons and boxes fully visible",
  "Winter forest pine branches with frost, gathered as Christmas greenery",
  "Red baubles packed in a wooden box for Christmas",
  "Mulled wine spices simmering in a saucepan for Christmas",
  "Holiday shopping bags carried along a snow-lit street at Christmas",
  "A living room where a Christmas tree is being decorated",
  "Carolers standing together on a snowy square at Christmas",
  "A red sled waiting on a front path decorated for Christmas",
  "Rolls of patterned paper and scissors ready for Christmas parcels",
  "A small nativity figurine set on a sideboard at Christmas",
  "Pine garland laid along a staircase for Christmas",
  "A Christmas star topper resting on a ladder step",
  "Candy canes standing in a ceramic jar for Christmas",
  "A snowman in a front yard wearing a scarf at Christmas",
  "A reindeer figure in a shop window dressed for Christmas",
  "A Christmas card and envelope lying on linen",
  "Lights being fastened along a roofline for Christmas",
  "A platter of roast vegetables served for Christmas dinner",
  "An advent calendar hanging on a kitchen door at Christmas",
  "A fresh fir tied to a car roof on the way home for Christmas",
  "A quiet Christmas morning with unopened parcels by the window",
];

/**
 * Situational, setting, and mood variations. The subject stays itself.
 * Used only when variety is above 0.25. Order changes on every fill.
 */
const SITUATION_PATTERNS = [
  "A quiet sunlit morning centered on {theme}",
  "A rain-streaked window with {theme} still the subject",
  "A blue-hour moment arranged around {theme}",
  "A tidy studio sweep with {theme} as the only subject",
  "A weekend market stall devoted to {theme}",
  "A bright storefront display of {theme}",
  "A misty dawn scene featuring {theme}",
  "A festive table setting whose focus is {theme}",
  "A warm lamp-lit evening centered on {theme}",
  "A close overhead view of {theme}",
  "A side-angle view of {theme} on a clean surface",
  "Another authentic setting where {theme} is unmistakable",
];

/** Professions the fallback must never invent when the user named a different role. */
const UNRELATED_JOB = /\b(bikers?|djs?|mechanic|mechanics|rockstars?|rock star|surfers?|bartenders?)\b/i;

let situationNonce = 0;

function variedSituations(theme: string): string[] {
  situationNonce += 1;
  const lines = SITUATION_PATTERNS.map((pattern) => pattern.replaceAll("{theme}", theme));
  const shift = situationNonce % lines.length;
  return [...lines.slice(shift), ...lines.slice(0, shift)];
}

const ACTOR_WORD =
  /\b(cats?|kittens?|dogs?|puppies|people|persons?|men|man|women|woman|children|child|babies|baby|animals?)\b/i;

/** Keeps a named subject and role. A cat chef is never replaced by a plate of food. */
export function enforceSubject(scene: string, lock: string): string {
  const subject = lock.trim();
  let text = scene.trim();
  if (!subject) return text;
  if (UNRELATED_JOB.test(text) && !UNRELATED_JOB.test(subject)) {
    text = `${subject} in a different setting, mood, and action, still exactly ${subject}`;
  }
  const actor = subject.match(ACTOR_WORD)?.[0];
  const chef = /\bchef\b/i.test(subject);
  const missingSubject = !text.toLowerCase().includes(subject.toLowerCase());
  const missingActor = Boolean(actor) && !ACTOR_WORD.test(text);
  const missingChef = chef && !/\bchef\b/i.test(text);
  if (missingSubject || missingActor || missingChef) {
    text =
      chef && actor
        ? `${subject}. A ${actor} chef is visibly cooking and interacting with the kitchen, never a plate of food alone. ${text}`
        : `${subject}. ${text}`;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** Share of quirky scenes. Zero at or below 0.25, about 0.55 at variety 1. */
/** Quirky share. Zero through Varied (below 0.5), partial at Creative, 0.55 at Weird. */
export function twistShare(variety: number): number {
  if (!(variety >= 0.5)) return 0;
  if (variety < 0.85) return 0.35;
  return 0.55;
}

/** Coherent scenes for any other theme. The theme is the subject, not a second random object. */
const GENERIC_PATTERNS = [
  "A clear commercial view centered on {theme}",
  "A styled tabletop whose only subject is {theme}",
  "A shop window display devoted to {theme}",
  "Morning light on a clean surface arranged as {theme}",
  "An overhead view of {theme} with only props that belong to it",
  "A close detail of {theme}",
  "A wide view of a place that is unmistakably about {theme}",
  "A cultural variation of {theme} using only objects that belong to it",
  "A festive arrangement that a viewer would name as {theme}",
  "A bright appetizing presentation of {theme}",
  "A tidy interior where {theme} is the obvious subject",
  "A market display selling {theme}",
  "A still life of {theme} on linen",
  "A family meal centered on {theme}",
  "Staff presenting {theme} to one customer",
  "A shelf arranged only around {theme}",
  "A living-room corner devoted to {theme}",
  "A bakery counter offering {theme}",
  "A sunlit studio sweep whose only subject is {theme}",
  "A side-angle commercial frame of {theme}",
  "A blue-hour commercial frame of {theme}",
  "A lamp-lit commercial frame of {theme}",
  "A second table styling of {theme}",
  "A third angle of {theme} in a clean setting",
  "A simple honest preparation of {theme}",
  "A finished serving of {theme} ready for a guest",
];

function scenesFrom(lines: readonly string[]): ThemeScene[] {
  return lines.map((scene, index) => ({
    scene,
    framing: FRAMINGS[index % FRAMINGS.length] ?? FRAMINGS[0],
  }));
}

export function scenesForTheme(themeEn: string): ThemeScene[] {
  const theme = themeEn.trim() || "the subject";
  if (/^christmas$/i.test(theme)) return scenesFrom(CHRISTMAS_SCENES);
  return scenesFrom(GENERIC_PATTERNS.map((pattern) => pattern.replaceAll("{theme}", theme)));
}

function shuffleLines(lines: readonly string[]): string[] {
  const copy = [...lines];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const current = copy[index];
    copy[index] = copy[swap] ?? current;
    copy[swap] = current;
  }
  return copy;
}

function withTheme(scene: string, themeEn: string): string {
  const trimmed = scene.trim();
  if (!trimmed) return `A coherent scene about ${themeEn}`;
  if (trimmed.toLowerCase().includes(themeEn.toLowerCase())) return trimmed;
  return `${trimmed}. This is a coherent ${themeEn} scene`;
}

/** Drafts first, then classic scenes. Situational fills are shuffled and only cover gaps. */
export function assembleThemeScenes(input: {
  themeEn: string;
  drafts: readonly string[];
  count: number;
  variety: number;
  avoid?: readonly string[];
  /** When set, every scene keeps this subject and role. */
  subjectLock?: string;
}): string[] {
  const lock = input.subjectLock?.trim() ?? "";
  const theme = lock || input.themeEn.trim() || "the subject";
  const variety = Number.isFinite(input.variety) ? Math.min(1, Math.max(0, input.variety)) : 1;
  const blocked = new Set((input.avoid ?? []).map((scene) => scene.trim().toLowerCase()).filter(Boolean));
  const local = shuffleLines(
    scenesForTheme(theme)
      .map((item) => item.scene)
      .filter((scene) => !blocked.has(scene.trim().toLowerCase())),
  );
  const width = variety <= 0 ? local.length : Math.max(1, Math.round(1 + (local.length - 1) * variety));
  const classic = local.slice(0, width);
  const twists = twistShare(variety) > 0 ? variedSituations(theme) : [];
  const mixed: string[] = input.drafts.map((scene) => withTheme(scene, theme));
  let classicIndex = 0;
  let twistIndex = 0;
  while (mixed.length < Math.max(input.count, classic.length + twists.length) && (classicIndex < classic.length || twistIndex < twists.length)) {
    const wantTwist =
      twists.length > 0 &&
      twistIndex < Math.round((classicIndex + twistIndex + 1) * twistShare(variety));
    if ((wantTwist || classicIndex >= classic.length) && twistIndex < twists.length) {
      mixed.push(withTheme(twists[twistIndex] ?? "", theme));
      twistIndex += 1;
      continue;
    }
    if (classicIndex < classic.length) {
      mixed.push(classic[classicIndex] ?? "");
      classicIndex += 1;
      continue;
    }
    break;
  }
  const chosen: string[] = [];
  const accepted: Concept[] = (input.avoid ?? []).map((scene) => conceptOf(scene, [theme]));
  for (const candidate of mixed) {
    if (chosen.length >= input.count) break;
    const concept = conceptOf(candidate, [theme]);
    if (accepted.some((previous) => conceptsConflict(previous, concept, variety))) continue;
    chosen.push(lock ? enforceSubject(candidate, lock) : candidate);
    accepted.push(concept);
  }
  return chosen.slice(0, input.count);
}
