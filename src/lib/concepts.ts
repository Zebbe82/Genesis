import { stockPeoplePoseKey } from "./people-variety";

/** Concept identity for one lot. Angle, light, and rewording do not make a new concept. */

export type Concept = {
  gestures: string[];
  objects: string[];
  tokens: string[];
  peoplePose?: string;
};

const GESTURES: { id: string; words: string[] }[] = [
  {
    id: "pour",
    words: [
      "pour",
      "poured",
      "pouring",
      "pours",
      "cascade",
      "cascading",
      "cascades",
      "stream",
      "streaming",
      "streams",
      "splash",
      "splashing",
      "splashes",
      "drizzle",
      "drizzling",
      "drizzles",
      "flow",
      "flowing",
      "flows",
    ],
  },
  { id: "stir", words: ["stir", "stirred", "stirring", "stirs"] },
  { id: "drink", words: ["drink", "drinking", "drinks", "drank", "sip", "sipped", "sipping", "sips"] },
  {
    id: "cut",
    words: [
      "cut",
      "cutting",
      "cuts",
      "slice",
      "slicing",
      "sliced",
      "slices",
      "chop",
      "chopping",
      "chopped",
      "chops",
      "score",
      "scoring",
      "scored",
      "scores",
    ],
  },
  {
    id: "hold",
    words: ["hold", "holding", "holds", "held", "carry", "carrying", "carried", "carries"],
  },
  { id: "walk", words: ["walk", "walking", "walked", "walks"] },
  { id: "sit", words: ["sit", "sitting", "sits", "sat"] },
];

const OBJECTS: { id: string; words: string[] }[] = [
  {
    id: "cup",
    words: ["cup", "cups", "mug", "mugs", "glass", "glasses", "tumbler", "demitasse", "teacup", "saucer"],
  },
  {
    id: "coffee",
    words: [
      "coffee",
      "espresso",
      "latte",
      "cappuccino",
      "americano",
      "macchiato",
      "mocha",
      "brew",
    ],
  },
  {
    id: "milk",
    words: ["milk", "cream", "creamer", "foam", "froth", "frothed", "steamed"],
  },
  { id: "bread", words: ["bread", "loaf", "loaves", "baguette"] },
  { id: "bicycle", words: ["bicycle", "bicycles", "bike", "bikes"] },
];

const STOP = new Set([
  "a",
  "an",
  "the",
  "of",
  "into",
  "in",
  "on",
  "onto",
  "with",
  "and",
  "or",
  "from",
  "to",
  "for",
  "about",
  "that",
  "this",
  "these",
  "those",
  "another",
  "other",
  "same",
  "its",
  "their",
  "them",
  "than",
  "then",
  "just",
  "very",
  "more",
  "most",
  "some",
  "any",
  "each",
  "every",
  "both",
  "not",
  "no",
  "nor",
  "but",
  "so",
  "if",
  "as",
  "be",
  "is",
  "are",
  "was",
  "were",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "also",
  "still",
  "already",
  "while",
  "during",
  "after",
  "before",
  "between",
  "among",
  "within",
  "without",
  "across",
  "along",
  "beside",
  "near",
  "inside",
  "outside",
  "upon",
  "via",
  "per",
  "plus",
  "using",
  "use",
  "used",
  "made",
  "make",
  "like",
  "such",
  "well",
  "only",
  "even",
  "much",
  "many",
  "few",
  "several",
  "own",
  "different",
  "various",
  "single",
  "whole",
  "part",
  "parts",
  "one",
  "two",
  "three",
  "over",
  "under",
  "through",
  "by",
  "at",
  "up",
  "down",
  "out",
  "off",
  "again",
  "further",
  "once",
  "here",
  "there",
  "when",
  "where",
  "why",
  "how",
  "all",
  "each",
  "which",
  "who",
  "whom",
  "what",
  "into",
  "photorealistic",
  "stock",
  "photograph",
  "illustration",
  "framing",
  "light",
  "accent",
  "color",
  "note",
  "include",
  "adult",
  "people",
  "frame",
  "original",
  "microstock",
  "set",
  "distinct",
  "slot",
  "camera",
  "distance",
  "time",
  "day",
  "documentary",
  "lifestyle",
  "still",
  "life",
  "environmental",
  "natural",
  "product",
  "gouache",
  "flat",
  "graphic",
  "colored",
  "pencil",
  "watercolor",
  "editorial",
  "ink",
  "wash",
  "paper",
  "linocut",
  "inspired",
  "soft",
  "painted",
  "side",
  "left",
  "right",
  "above",
  "overhead",
  "close",
  "wide",
  "low",
  "high",
  "angle",
  "view",
  "shot",
  "behind",
  "front",
  "profile",
  "center",
  "medium",
  "morning",
  "afternoon",
  "evening",
  "dusk",
  "dawn",
  "overcast",
  "window",
  "warm",
  "cool",
  "golden",
  "blue",
  "hour",
  "studio",
  "diffused",
  "shadow",
  "sun",
  "night",
  "clear",
  "clean",
  "quiet",
  "small",
  "large",
  "big",
  "little",
  "simple",
  "fresh",
  "new",
  "old",
  "young",
  "empty",
  "full",
  "open",
  "closed",
  "long",
  "short",
  "tall",
  "tiny",
  "huge",
  "hero",
  "correct",
  "anatomy",
  "faces",
  "number",
  "limbs",
  "five",
  "fingers",
  "visible",
  "hand",
  "hands",
  "extra",
  "missing",
  "fused",
  "body",
  "incoherent",
  "melted",
  "objects",
  "letters",
  "numbers",
  "logos",
  "watermarks",
  "signage",
  "garbled",
  "writing",
  "anywhere",
  "image",
  "render",
  "text",
  "order",
  "asked",
  "spelled",
  "correctly",
  "decorative",
  "border",
  "four",
  "sides",
  "outer",
  "margin",
  "crop",
  "cannot",
  "bleed",
  "composition",
  "letterboxing",
  "file",
  "cropped",
  "keep",
  "every",
  "important",
  "edge",
  "subject",
  "inset",
  "generous",
  "eat",
  "featured",
  "seen",
  "turned",
  "away",
  "partly",
  "around",
  "built",
  "featuring",
  "connected",
  "suggest",
  "stands",
  "stand",
]);

function roots(word: string): string[] {
  const forms = new Set<string>([word]);
  if (word.length > 5 && word.endsWith("ing")) forms.add(word.slice(0, -3));
  if (word.length > 4 && word.endsWith("ed")) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("es")) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) forms.add(word.slice(0, -1));
  for (const form of [...forms]) {
    if (form.length > 4 && form.endsWith("e")) forms.add(form.slice(0, -1));
    if (/[bcdfghjklmnpqrstvwxz]$/.test(form)) forms.add(form + form.slice(-1));
  }
  return [...forms];
}

function familyIndex(groups: { id: string; words: string[] }[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const word of group.words) {
      for (const form of roots(word)) map.set(form, group.id);
    }
  }
  return map;
}

const GESTURE_INDEX = familyIndex(GESTURES);
const OBJECT_INDEX = familyIndex(OBJECTS);

export function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

function lookup(index: Map<string, string>, token: string): string | undefined {
  return index.get(token) ?? index.get(roots(token)[0] ?? token);
}

export function conceptOf(text: string, ignore: readonly string[] = []): Concept {
  const peoplePose = stockPeoplePoseKey(text);
  const ignored = new Set(ignore.flatMap((item) => tokenize(item)));
  const gestures = new Set<string>();
  const objects = new Set<string>();
  const tokens: string[] = [];
  let lastContent = "";

  for (const token of tokenize(text)) {
    const gesture = lookup(GESTURE_INDEX, token);
    const object = lookup(OBJECT_INDEX, token);
    if (gesture) gestures.add(gesture);
    if (object) objects.add(object);
    if (gesture || object || ignored.has(token) || STOP.has(token)) continue;
    if (token.length <= 3) continue;
    tokens.push(token);
    lastContent = token;
  }

  const uniqueTokens = [...new Set(tokens)].sort();
  if (gestures.size === 0 && objects.size === 0 && lastContent) objects.add(`noun:${lastContent}`);

  return {
    gestures: [...gestures].sort(),
    objects: [...objects].sort(),
    tokens: uniqueTokens,
    ...(peoplePose ? { peoplePose } : {}),
  };
}

export function conceptKey(concept: Concept): string {
  return `g:${concept.gestures.join(",")}|o:${concept.objects.join(",")}|t:${concept.tokens.join(",")}${concept.peoplePose ? `|p:${concept.peoplePose}` : ""}`;
}

export function conceptFromKey(key: string): Concept {
  const read = (label: string) =>
    key.match(new RegExp(`${label}:([^|]*)`))?.[1]?.split(",").filter(Boolean) ?? [];
  return {
    gestures: read("g"),
    objects: read("o"),
    tokens: read("t"),
    ...(read("p")[0] ? { peoplePose: read("p")[0] } : {}),
  };
}

function bare(concept: Concept): boolean {
  return concept.gestures.length === 0 && concept.objects.length === 0 && concept.tokens.length === 0;
}

/**
 * Variety 0 never conflicts.
 * Above 0, only a near-duplicate conflicts: two empty scenes, the same gesture
 * plus a shared object, two shared object families, or two shared content words
 * after the theme has been removed. One shared word is not enough.
 * Distinct explicit human poses are kept as useful stock variations.
 */
export function conceptsConflict(left: Concept, right: Concept, variety: number): boolean {
  if (!(variety > 0)) return false;
  if (left.peoplePose && right.peoplePose && left.peoplePose !== right.peoplePose) return false;
  if (bare(left) && bare(right)) return true;
  const sharedObjects = left.objects.filter((object) => right.objects.includes(object));
  const sharedGesture = left.gestures.some((gesture) => right.gestures.includes(gesture));
  if (sharedGesture && sharedObjects.length > 0) return true;
  if (sharedObjects.length >= 2) return true;
  const sharedTokens = left.tokens.filter((token) => right.tokens.includes(token));
  return sharedTokens.length >= 2;
}
