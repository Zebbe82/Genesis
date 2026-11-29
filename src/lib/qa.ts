import type { AccountingObserver } from "./openrouter-accounting";
import sharp from "sharp";
import { foodMustStayFresh, FRESH_FOOD_LINE, parseCreative, type CreativeControls, type VisualStyle } from "./creative";
import type { Brief, CullDefect } from "./types";
import { chatText, extractJson, isOpenRouterCreditError } from "./openrouter";
import { ACTIVE_CULL_JUDGE, BACKUP_CULL_JUDGE, PRIMARY_CULL_MODEL, isNoPeople } from "./models";
import { categorySubject, coreSubject } from "./themes";
import { CLEAR_KEEP_REASON, QA_DOUBT_REASON, QA_ERROR_REASON, QA_INVALID_REASON, QA_TIMEOUT_REASON, isParserMiss, isUnjudgedReason } from "./cull-reason";
import { cullModuleById, type CullModule } from "./cull-checklist";
import { labEnabled } from "./lab-enabled";
import type { LabProfile } from "./lab-types";

export type ReviewResult = {
  judgeModel?: string;
  verdict: "keep" | "reject";
  reason: string;
  defects: CullDefect[];
  namedDefect?: string;
  physicalCheck?: string;
  /** 0–100 rank among clean images. It never decides keep or reject. */
  score?: number;
  /** Short composition tag. It never decides keep or reject. */
  visualGroup?: string;
};

const KEPT: ReviewResult = { verdict: "keep", reason: CLEAR_KEEP_REASON, defects: [] };

export const QA_ATTEMPT_MS = 90_000;
export const QA_FIRST_TOKENS = 1200;
export const QA_DETAIL_TOKENS = 1800;

export class QualityCheckError extends Error {
  constructor(message = QA_ERROR_REASON) {
    super(message);
    this.name = "QualityCheckError";
  }
}

const DANGLING_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "holds",
  "with",
  "of",
  "in",
  "to",
  "for",
  "on",
  "at",
  "by",
  "from",
  "and",
  "or",
  "that",
  "which",
]);

const STYLE_ILLUSTRATION = "The image is a realistic photograph instead of the requested illustration.";
const STYLE_RENDER = "The image is a real-world photograph instead of the requested 3D render.";
const STYLE_PHOTO = "The image is an illustration instead of the requested realistic photograph.";
const PEOPLE_NONE = "Visible person or hand in a No People batch.";
const ROTTEN_FOOD = "The food looks rotten, spoiled, moldy, or unappetizingly decayed.";
const HAND_OR_PERSON = /\b(hand|hands|person|people|human|finger|fingers|palm|body)\b/i;

/** Do not shrink a generated frame below this edge. Larger files are fit inside it. */
export const QA_MAX_EDGE = 1536;
const QA_TEXT_EDGE = 2304;

export const JUDGE_PRIMARY = PRIMARY_CULL_MODEL;

const REAL_DEFECTS = new Set([
  "anatomy",
  "hands",
  "hand",
  "floating",
  "gravity",
  "sospesi",
  "integrity",
  "style_mismatch",
  "style",
  "medium",
  "people",
  "person",
  "theme",
  "tema",
]);

export function qaEdge(longSide: number): number {
  if (!Number.isFinite(longSide) || longSide < 1) return QA_MAX_EDGE;
  return longSide > QA_MAX_EDGE ? QA_MAX_EDGE : Math.round(longSide);
}

/** Two agreeing votes win. A split takes the third vote, then a 2-of-3 majority. */
export function juryVerdict(
  first: "keep" | "reject",
  second: "keep" | "reject",
  tiebreak?: "keep" | "reject" | null,
): "keep" | "reject" {
  if (first === second) return first;
  if (tiebreak === "keep" || tiebreak === "reject") {
    const keeps = [first, second, tiebreak].filter((vote) => vote === "keep").length;
    return keeps >= 2 ? "keep" : "reject";
  }
  return "reject";
}

export type ReviewContext = {
  style?: VisualStyle | string;
  scene?: string;
};

/** A reason that stops on a function word is not a finished sentence. */
export function isDanglingReason(raw: string): boolean {
  const core = raw.replace(/[.!?]+$/g, "").trim();
  if (!core) return false;
  const last = core.split(/\s+/).pop()?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
  return DANGLING_WORDS.has(last);
}

export function completeDefectSentence(defect: string, style?: string): string {
  const id = defect.trim().toLowerCase();
  if (id === "style_mismatch" || id === "style" || id === "medium") {
    if (style === "illustration") return STYLE_ILLUSTRATION;
    if (style === "render3d") return STYLE_RENDER;
    if (style === "photo") return STYLE_PHOTO;
    return "The image does not match the requested visual style.";
  }
  if (id === "people" || id === "person") return PEOPLE_NONE;
  if (id === "theme" || id === "tema") return "The image does not depict the requested topic.";
  if (id === "floating" || id === "gravity" || id === "sospesi") {
    return "An object is floating and nothing underneath supports its weight.";
  }
  if (id === "anatomy" || id === "hands") {
    return "The hands, face, or limbs show an obvious anatomical defect.";
  }
  if (id === "integrity" || id === "text" || id === "testi") {
    return "Objects melt together or the image contains unreadable text.";
  }
  return "The image shows a visible defect and does not pass inspection.";
}

/** JSON that never finished a keep or verdict field. */
export function verdictWasCut(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.includes("{")) return false;
  if (/"keep"\s*:\s*(true|false)\b/i.test(trimmed)) return false;
  if (/"verdict"\s*:\s*"[^"]+"/i.test(trimmed)) return false;
  if (/"verdetto"\s*:\s*"[^"]+"/i.test(trimmed)) return false;
  return true;
}

function foodHint(context?: { baseSubject?: string; notes?: readonly string[] } | string): string {
  if (!context) return "";
  if (typeof context === "string") return context;
  return `${context.baseSubject ?? ""} ${(context.notes ?? []).join(" ")}`;
}

type JudgeContext = {
  baseSubject?: string;
  themeEn?: string;
  notes?: readonly string[];
};

/** The user's topic only. A string argument is a food hint and is never the topic. */
export function requestedTopic(context?: JudgeContext | string): string {
  if (!context || typeof context === "string") return "";
  const base = (context.baseSubject ?? "").trim();
  const theme = (context.themeEn ?? "").trim();
  const notes = (context.notes ?? []).map((note) => note.trim()).filter(Boolean).join(" ");
  if (base && notes && !base.toLowerCase().includes(notes.toLowerCase())) return `${base} — ${notes}`;
  if (base) return base;
  if (theme) return theme;
  return notes;
}

const CHECK_CLEAR =
  /^(nothing|none|ok|clear|no|n\/a|no problem|no defect|no impossibility|physically sound|all sound|everything is (fine|sound|normal))\b/i;

/** A written check that names a real break, not a clean pass. */
export function physicalCheckIsClear(text: string | undefined): boolean {
  const value = (text ?? "").trim();
  if (!value) return true;
  return CHECK_CLEAR.test(value);
}

/** Prompt-blind inspector. A string argument is used only to decide the food rule and is never printed. */
export function holisticInspectorPrompt(
  creative: CreativeControls,
  context?: JudgeContext | string,
): string {
  const styleLine =
    creative.visualStyle === "illustration"
      ? `Requested style is illustration (Illustration / Vector). The image MUST be a 2D illustration, vector, or stylized graphic artwork. If the image is a realistic or live-action photograph, MUST REJECT with "${STYLE_ILLUSTRATION}"`
      : creative.visualStyle === "render3d"
        ? `Requested style is render3d (3D Render). If the image is a flat real-world live-action photograph, MUST REJECT with "${STYLE_RENDER}"`
        : `Requested style is photo (Realistic Photo). If the image is a 2D cartoon or vector illustration, MUST REJECT with "${STYLE_PHOTO}"`;
  const peopleLine =
    creative.people === "none"
      ? `People is none (No People). Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people. Only reject for people or anatomy when an unmistakable human body part or human hand is clearly visible. If an unmistakable human, face, body part, bare hand, or gloved hand is clearly visible, MUST REJECT with "${PEOPLE_NONE}"`
      : "People may appear. Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people. Only reject for people or anatomy when an unmistakable human body part or human hand is clearly visible. Normal gloves or mittens with a coherent hand shape are not a defect.";
  const hinted = foodHint(context);
  const foodLine = foodMustStayFresh(hinted)
    ? `Food freshness. Food, drinks, produce, and culinary scenes must look ${FRESH_FOOD_LINE}. If food looks rotten, moldy, spoiled, or unappetizingly decayed, MUST REJECT with "${ROTTEN_FOOD}"`
    : "";
  const topic = requestedTopic(context);
  const topicLine = topic ? `Requested topic: ${topic}. A buyer searching for this topic must recognize it in the picture.` : "";
  const backgroundLine = creative.background === "white"
    ? "Requested background: isolated on pure white with shadowless lighting, suitable for a clean cutout. Reject clearly visible cast shadows, gray halos, gradients or a visible horizon. Essential subject props are allowed. A plain white void is the requested studio setup, not a floating-object defect."
    : creative.background === "black"
      ? "Requested background: isolated on a seamless black background. Essential props and natural contact shadows are allowed; a room, street, landscape or visibly different backdrop is a background mismatch."
      : "";
  return `You are a senior commercial stock image inspector. Carefully inspect every visible hand, face, object, and utensil, and the WHOLE scene. Return compact JSON only:
{"decision":"keep|reject|review","defect":"none|anatomy|faces|animals|floating|integrity|geometry|perspective|light|food|clothes|architecture|vehicles|text|artifacts|framing|background|style_mismatch|people|theme|other","reason":"One short English sentence.","focus":null,"score":80,"visual_group":"short-composition-tag"}
Do the scene inventory and physical checks internally; do NOT output an inventory, checklist or reasoning transcript. Aim for less than 100 visible output tokens. reason is at most 18 words. Never stop mid-sentence.
Use decision keep only after all global checks pass, defect none, and reason "No problem found." Default to keep for a sound picture. Clearly visible defects mean decision reject with a specific defect and reason.
Use decision review only for a specific, potentially visible defect that a second look can resolve. Do not request a second look merely because a hidden part or tiny distant detail cannot be counted. Natural occlusion alone is not uncertainty or a defect. For a real doubt, explain it and set focus to [y_min,x_min,y_max,x_max] in coordinates 0..1000 of the FULL image, or null for a scene-wide doubt. The second inspection should resolve the doubt when visible evidence allows it.
You do not receive the generation scene. You receive only the requested topic, the visual style, and the people rule. Do not invent a scene prompt, and do not excuse a picture because a hidden prompt might have asked for it.

1. Global inventory, internally. Note camera angle, subjects and actions, all visible objects, surfaces and boundaries. Check the whole frame, including the background; count body and object parts. Inspect animals, faces, proportions, perspective, shadows, reflections, clothing, architecture, vehicles, text and generation artifacts as well as hands. Do not decide yet.
Perspective foreshortening and glass refraction are not defects. In an overhead / top-down shot, an open laptop screen viewed from above naturally looks like a thin tilted strip along the bottom edge of the keyboard. That is normal perspective foreshortening, not a backwards or incomplete laptop. Fingers seen through a colored glass bottle are normal optical refraction, not deformed fingers. A raised hand with the palm facing the camera naturally has the thumb on the outer side. Do not invent a left/right thumb-side error when a hand has five normal, well-formed fingers. Two people lying side by side with their inner arms resting next to each other is a normal pose.

2. Physical and anatomical checks, internally. Check every element against the rules below. A short output must never mean a partial inspection.
Anatomical ownership and structure. Every visible hand, arm, leg, or head must connect to one specific body. A person has two hands and two arms. A limb that connects to nobody, or an extra limb when that body already has its pair, is a defect. Fused, extra, or deformed fingers and impossible joints are defects. A hand holding a cup, handle, pan, utensil, or viewed from the side naturally shows only 3 or 4 visible fingers because the thumb or other fingers are occluded behind the object. Natural perspective occlusion with normal finger joints is a PERFECT hand — KEEP IT. Do NOT reject a normal grip as "missing fingers". Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people. Only reject for people or anatomy when an unmistakable human body part or human hand is clearly visible. Reject a person with three arms or three hands, or a disembodied orphan hand on a desk when that person's two hands are already visible elsewhere. Clearly fused, melted, or extra fingers are defects. Five normal, well-formed fingers are not.
Support, boundaries, and gravity. For every object, find the surface under it and compare the object's base and center of mass with that surface's real edge. If the surface ends before the object ends, and the overhang has nothing under it, the object is unsupported. A brush, spoon, stick, or utensil touching an object only from above or the side does NOT support its weight. Legs, feet, and brackets must actually meet the surface below them. An object fixed to a vertical wall with no shelf or support that can hold it, or a support that stops in empty air, is unsupported. A bowl bolted directly to a wall, or a tray leg floating above the counter, is unsupported. An object hanging past a table edge over empty floor space is unsupported. A solid object with nothing under it and nobody holding it is floating. A bottle or other object floating in mid-air while the hand only holds the pulled-out dropper cap above it is floating.
Functional scene logic. Reject a person holding or looking at a desktop monitor whose screen faces the empty side of the desk away from them. Reject a laptop that is only a keyboard base with no screen lid attached at all. An open laptop seen from above, with the screen foreshortened into a thin strip, is complete and is a keep.
Equilibrium and tilt. An unheld rigid object cannot lean or tilt so that its center of mass falls outside its base of support unless a visible prop, hand, or brace is holding it up. Every object resting on the same surface must share one gravity and one perspective. A vessel lying on its side cannot behave as if it were upright.
Liquid physics and sealed containers. Liquid in a stationary, untouched vessel rests level with gravity. It does not splash, swirl, or climb the wall on its own, and it does not stay sideways in a tilted or lying vessel. Liquid cannot pour, spray, or pass through a closed cap, cork, lid, or solid wall. Liquid pouring from thin air, or spraying through a closed cork, has no source.
Causal origin and object geometry. A pour, stream, flame, smoke plume, or taut line must start at a real source in the right place: an open container, spout, wick, or anchor that is actually there and aimed at it. A phenomenon that begins in empty space, or from the outside of a closed vessel, has no source. Inspect cutlery, utensils, tools, and vessels from end to end. MUST REJECT any object with duplicated or mirrored functional ends or a missing handle: a fork with prongs or tines on both ends (two toothed ends and no handle), a spoon with bowls on both ends, a knife with blades on both ends, a brush or pen with tips on both ends, a balloon with two functional ends, or a cup or mug with malformed or merged double handles. Reject watermarks or visibly malformed lettering that affects the image. An object that does not belong with the subject, and makes the picture about something else, is a mismatch.
Topic, medium, and people. A viewer who was told only the requested topic must be able to name that topic from the picture. An unusual or playful situation is acceptable when the topic is still what the picture is about. A picture that is really some other subject is a mismatch.
${styleLine}
${peopleLine}
${topicLine}
${backgroundLine}
${foodLine}

3. Return only the compact decision after checking the entire scene. Use focus [y0,x0,y1,x1] in 0..1000 for a text rejection or a visual doubt. Text that is simply small, naturally out of focus, or too distant to read is not evidence of malformed lettering. score is 0-100 and ranks clean images only; it never changes the verdict. visual_group describes composition only and never changes the verdict. Preserve legitimate stylization and clearly intentional humorous or paradoxical concepts when the requested subject remains recognizable; inspect their execution for unintended structural defects.`.replace(/\n{3,}/g, "\n").trim();
}

/** User text for the judge. Visual style, people, and the requested topic only. */
export function inspectorUserText(input: {
  background?: string;
  visualStyle: string;
  people: string;
  baseSubject?: string;
  themeEn?: string;
  notes?: readonly string[];
}): string {
  const style =
    input.visualStyle === "illustration" ? "illustration" : input.visualStyle === "render3d" ? "render3d" : "photo";
  const people = input.people === "none" || input.people === "no_people" ? "none" : "allowed";
  const lines = [`Requested Visual Style: ${style}.`, `Requested People rule: ${people}.`];
  if (input.background === "white" || input.background === "black") lines.push(`Requested isolated background: ${input.background}.`);
  const topic = requestedTopic(input);
  if (topic) lines.push(`Requested topic: ${topic}.`);
  const base = (input.baseSubject ?? "").trim();
  if (base) lines.push(`Category subject: ${base}.`);
  if (foodMustStayFresh(`${base} ${input.themeEn ?? ""} ${(input.notes ?? []).join(" ")}`)) {
    lines.push(`Food must look ${FRESH_FOOD_LINE}.`);
  }
  lines.push("Carefully inspect every visible hand, face, object, and utensil.");
  lines.push("Inspect the entire scene and return only the compact decision JSON.");
  return lines.join(" ");
}

export type PeopleVerdict = {
  keep: boolean;
  defect?: string;
  reason?: string;
};

/** No People rejects for a person or a hand need a second model before they count. */
export function needsPeopleConfirmation(people: string | null | undefined, verdict: PeopleVerdict): boolean {
  if (!isNoPeople(people) || verdict.keep) return false;
  const defect = (verdict.defect ?? "").trim().toLowerCase();
  const reason = verdict.reason ?? "";
  if (defect === "people" || defect === "person") return true;
  if (defect === "anatomy" || defect === "hands" || defect === "hand") return HAND_OR_PERSON.test(`${defect} ${reason}`);
  return false;
}

/** Gemini keep:true overturns a Luna people or hand reject. Any other Gemini reply leaves the reject. */
export function resolveNoPeopleConfirmation(primary: ReviewResult, gemini: ReviewResult | null): ReviewResult {
  if (primary.verdict !== "reject") return primary;
  if (gemini?.verdict === "keep") return { verdict: "keep", reason: CLEAR_KEEP_REASON, defects: [] };
  return primary;
}

const UNSURE =
  /\b(forse|probabilmente|non sono sicur[oa]|non è chiaro|non e chiaro|incerto|incerta|potrebbe|maybe|unsure|not sure|unclear|possibly|hard to tell)\b/i;

const VERDICT_WORD =
  /^(keep|reject|tieni|tenere|tenuta|scarta|scartare|scartata|sì|si|yes|no|rifiuta|rifiutata|passa)(?=$|[^\p{L}\p{N}_])[:\-\s,.]*([\s\S]*)$/iu;

const VERDICT_KEYS = ["verdict", "verdetto", "esito", "decision", "result", "risultato", "outcome"];
const REASON_KEYS = [
  "reason",
  "motivo",
  "spiegazione",
  "commento",
  "comment",
  "note",
  "descrizione",
  "dettaglio",
  "messaggio",
];

const ENGLISH_OR_FIELD =
  /\b(verdict|reason|verdetto|motivo|json|keep|reject|null|undefined|error|parser|incomplete|failed|failure|extra|missing|fingers?|limbs?|melted|garbled|asymmetrical|asymmetric|border|copyspace|hands?|faces?|text|objects?|image|broken|nonsense|unintended|visible|clear|problem|the|and|with|left|right)\b/i;

function verdictFromWord(value: string): "keep" | "reject" | null {
  const word = value.trim().toLowerCase().replace(/[.!?]+$/g, "");
  if (["keep", "tieni", "tenere", "tenuta", "sì", "si", "yes", "passa"].includes(word)) return "keep";
  if (["reject", "scarta", "scartare", "scartata", "no", "rifiuta", "rifiutata"].includes(word)) {
    return "reject";
  }
  return null;
}

function leadingVerdict(value: string): { verdict: "keep" | "reject"; rest: string } | null {
  const trimmed = value.trim();
  const exact = verdictFromWord(trimmed);
  if (exact && trimmed.split(/\s+/).length === 1) return { verdict: exact, rest: "" };
  const match = trimmed.match(VERDICT_WORD);
  if (!match) return null;
  const verdict = verdictFromWord(match[1] ?? "");
  if (!verdict) return null;
  return { verdict, rest: (match[2] ?? "").trim() };
}

function tidy(value: string): string {
  const text = value.replace(/\s+/g, " ").trim().slice(0, 280);
  if (!text) return "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A finished English sentence is kept as written.
 * Keyword maps are not applied here. Callers use them only when this returns null.
 */
export function plainCustomerReason(raw: string): string | null {
  const text = tidy(raw);
  if (text.length < 8 || isParserMiss(text) || isDanglingReason(text)) return null;
  if (ENGLISH_OR_FIELD.test(text) && !/\b(the|a|an|is|are|has|with)\b/i.test(text)) return null;
  if (!/\b(the|a|an|is|are|has|have|with|on|of|and|this|there)\b/i.test(text)) return null;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function englishDefect(raw: string): string | null {
  const text = raw.toLowerCase();
  if (/fuori tema|non riguarda|off-theme|unrelated to the theme|not about the theme|requested topic|does not depict/.test(text)) {
    return "The image is off-theme and is not about the requested theme.";
  }
  if (/fuori posto|out of place|surreal|assurd|ombrello da spiaggia|beach umbrella|telescop|non c'entra/.test(text)) {
    return "An object is out of place in the scene.";
  }
  if (/testa tagliat|testa è tagliata|head is cut|head cut off|cropped head|face is cut|volto tagliat/.test(text)) {
    return "The head is cut off by the edge of the frame.";
  }
  if (/bacchetta|\bbaton\b|leggio|music stand/.test(text)) {
    return "The baton is floating and does not rest on the music stand.";
  }
  if (/pianoforte|\bpiano\b|black keys|tasti neri/.test(text)) {
    return "The piano's black keys do not follow the real pattern.";
  }
  if (/sospes|floating|hover|non appoggia/.test(text)) {
    return "An object is floating and does not rest on the surface.";
  }
  if (/dita|\bdito\b|fingers?/.test(text)) return "There are extra or missing fingers.";
  if (/\b(arti|arto|braccio|braccia|gamba|gambe|limbs?)\b/.test(text)) {
    return "There are extra or missing limbs.";
  }
  if (/viso|faccia|faces?|asymmetr/.test(text)) return "The face is distorted.";
  if (/persona|people|person|someone|human|mano|mani|\bhands?\b/.test(text) && /no people|should not|objects only|visible/.test(text)) {
    return "A person or a hand is visible, but this batch asked for no people.";
  }
  if (/testo|scritt|garbled|watermark|\btext\b|letters?/.test(text)) return "There is unreadable text.";
  if (/bordo|bordi|cornice|\bborder\b|\bframe\b/.test(text)) return "The border is missing on one or more sides.";
  if (/centro|copyspace|empty center|\bmiddle\b/.test(text)) return "The center is not empty.";
  if (/oggetto|melted|incoerent|impossible/.test(text)) return "There are incoherent objects.";
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return asRecord(value[0]);
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const joined = value.map((item) => String(item).trim()).filter(Boolean).join(". ");
      if (joined) return joined;
    }
  }
  return "";
}

function loosePairs(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  const pattern =
    /["']?(verdict|verdetto|esito|decision|result|risultato|reason|motivo|spiegazione|commento|comment|note|descrizione)["']?\s*[:=]\s*["']?([^"'\n}{]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const key = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim().replace(/[,;]+$/g, "");
    if (key && value && !found[key]) found[key] = value;
  }
  return found;
}

function moduleForReason(reason: string): CullModule | undefined {
  const text = reason.toLowerCase();
  if (/fuori tema|non riguarda|off-theme|unrelated|requested theme|requested topic|does not depict/.test(text)) return cullModuleById("tema");
  if (/fuori posto|out of place|surreal|assurd|non c'entra|beach umbrella|telescop/.test(text)) {
    return cullModuleById("coerenza");
  }
  if (/testa tagliat|testa è tagliata|head is cut|head cut off|cropped head|volto tagliat/.test(text)) {
    return cullModuleById("inquadratura");
  }
  if (/bacchetta|\bbaton\b|leggio|music stand|sospes|floating|hover|non appoggia|gallegg/.test(text)) {
    return cullModuleById("sospesi");
  }
  if (/dita|\bdito\b|pollice|fingers?|mano|mani|\bhand/.test(text)) return cullModuleById("anatomia");
  if (/\b(arti|arto|braccio|braccia|gamba|gambe|limbs?|collo)\b/.test(text)) return cullModuleById("anatomia");
  if (/viso|faccia|occhi|denti|orecch|faces?|asymmetr/.test(text)) return cullModuleById("volti");
  if (/zampa|zampe|becco|animale|coda/.test(text)) return cullModuleById("animali");
  if (/forchetta|rebbi|coltello|forbici|pettine|spazzolino/.test(text)) return cullModuleById("utensili");
  if (/piatto|ciotola|bicchiere|tazza|bottiglia|posata/.test(text)) return cullModuleById("stoviglie");
  if (/ombra|rifless|specchio|rifrazione/.test(text)) return cullModuleById("luce");
  if (/cibo|frutta|pesce/.test(text)) return cullModuleById("cibo");
  if (/cucitura|bottone|cerniera|scarpa|cappello|manica/.test(text)) return cullModuleById("abiti");
  if (/porta|finestra|gradin|ringhiera|mensola|piastrel/.test(text)) return cullModuleById("architettura");
  if (/ruota|bicicletta|volante|telaio/.test(text)) return cullModuleById("veicoli");
  if (/testo|scritt|letter|logo|etichett|garbled|watermark|\btext\b/.test(text)) return cullModuleById("testi");
  if (/ingranaggio|simmetr|contorno/.test(text)) return cullModuleById("geometria");
  if (/prospettiva|profondità|profondita/.test(text)) return cullModuleById("prospettiva");
  if (/sciolt|duplicat|texture|fantasma|framment/.test(text)) return cullModuleById("artefatti");
  return undefined;
}

function defectFromReason(reason: string): CullDefect | null {
  const cullModule = moduleForReason(reason);
  if (!cullModule) return null;
  return { id: cullModule.id, title: cullModule.title, reason };
}

function defectsFromRecord(record: Record<string, unknown> | null, fallback: string): CullDefect[] {
  const raw = record?.defects ?? record?.difetti;
  if (!Array.isArray(raw)) return [];
  const found: CullDefect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const fields = item as Record<string, unknown>;
    const id = typeof fields.id === "string" ? fields.id.trim() : "";
    const cullModule = cullModuleById(id);
    if (!cullModule) continue;
    const written = typeof fields.reason === "string" ? fields.reason : fallback;
    if (UNSURE.test(written)) continue;
    const reason =
      (!isDanglingReason(written) ? plainCustomerReason(written) : null) ??
      englishDefect(written) ??
      (plainCustomerReason(fallback) ? fallback : null);
    if (!reason || isParserMiss(reason)) continue;
    found.push({ id: cullModule.id, title: cullModule.title, reason });
  }
  return found;
}

function decide(
  verdict: "keep" | "reject" | null,
  reason: string,
  options?: { defect?: string; style?: string; schemaKeep?: boolean },
): { verdict: "keep" | "reject"; reason: string } | null {
  if (verdict === "keep") {
    return { verdict: "keep", reason: CLEAR_KEEP_REASON };
  }
  if (verdict !== "reject") return null;
  if (isParserMiss(reason) && !options?.schemaKeep) return null;
  const namedDefect = REAL_DEFECTS.has((options?.defect ?? "").trim().toLowerCase());
  if (UNSURE.test(reason) && !isDanglingReason(reason) && !namedDefect) {
    return { verdict: "keep", reason: CLEAR_KEEP_REASON };
  }
  const finished = plainCustomerReason(reason);
  if (finished && !isParserMiss(finished)) {
    return { verdict: "reject", reason: finished };
  }
  const mapped = englishDefect(reason);
  if (mapped && !isDanglingReason(mapped) && !isParserMiss(mapped)) {
    return { verdict: "reject", reason: mapped };
  }
  if (options?.schemaKeep || options?.defect || isDanglingReason(reason)) {
    return { verdict: "reject", reason: completeDefectSentence(options?.defect ?? "", options?.style) };
  }
  return null;
}

function booleanKeep(record: Record<string, unknown> | null): "keep" | "reject" | null {
  if (!record || !Object.prototype.hasOwnProperty.call(record, "keep")) return null;
  const value = record.keep;
  if (value === true || value === "true") return "keep";
  if (value === false || value === "false") return "reject";
  return null;
}

/**
 * Reads a loose culling answer. Returns null when there is no clear keep
 * and no reject with a plain English reason. Parser text is never returned.
 * Doubt without a named defect is a keep. A named defect stays a reject.
 */
export function interpretReview(text: string, context?: ReviewContext): ReviewResult | null {
  const source = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
  if (!source) return null;

  let record = null as Record<string, unknown> | null;
  try {
    record = asRecord(extractJson(source));
  } catch {
    record = null;
  }

  const pairs = loosePairs(source);
  const verdictText = record ? stringField(record, VERDICT_KEYS) : "";
  const fromField = verdictText ? leadingVerdict(verdictText) ?? null : null;
  const fromPair = pairs.verdict || pairs.verdetto || pairs.esito || pairs.decision || pairs.result || pairs.risultato;
  const fromLoose = fromPair ? leadingVerdict(fromPair) : null;
  const fromWhole = leadingVerdict(source);
  const fromKeep = booleanKeep(record);
  const verdict = fromKeep ?? fromField?.verdict ?? fromLoose?.verdict ?? fromWhole?.verdict ?? null;
  const defect = record && typeof record.defect === "string" ? record.defect.trim() : "";
  const physicalCheck = record ? stringField(record, ["physical_and_anatomical_check", "what_is_wrong"]) : "";

  const reasonFromRecord = record ? stringField(record, REASON_KEYS) : "";
  const reasonFromPairs =
    pairs.reason || pairs.motivo || pairs.spiegazione || pairs.commento || pairs.comment || pairs.note || pairs.descrizione || "";
  const reason =
    reasonFromRecord ||
    reasonFromPairs ||
    fromField?.rest ||
    fromLoose?.rest ||
    fromWhole?.rest ||
    "";

  const decided = decide(verdict, reason, {
    defect,
    style: context?.style,
    schemaKeep: fromKeep != null,
  });
  if (!decided) return null;
  const checkBreaks = !physicalCheckIsClear(physicalCheck);
  if (decided.verdict !== "reject" && !checkBreaks) {
    return attachScore({ ...decided, defects: [], namedDefect: defect, physicalCheck }, record);
  }
  const fromCheck = checkBreaks ? plainCustomerReason(physicalCheck) ?? englishDefect(physicalCheck) : null;
  const verdictReason =
    decided.verdict === "reject" ? decided.reason : fromCheck || "The picture breaks a physical or thematic rule.";
  const listed = defectsFromRecord(record, verdictReason);
  const inferred = defectFromReason(verdictReason);
  return attachScore(
    {
      verdict: "reject",
      reason: verdictReason,
      namedDefect: defect || (inferred?.id ?? ""),
      physicalCheck,
      defects: listed.length > 0 ? listed : inferred ? [inferred] : [],
    },
    record,
  );
}

/** Rank score only. A high score cannot overturn a defect. */
export function readRankScore(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return undefined;
  return Math.max(0, Math.min(100, Math.round(number)));
}

function visualGroupOf(record: Record<string, unknown> | null): string | undefined {
  const raw = record?.visual_group ?? record?.composition_summary;
  if (typeof raw !== "string") return undefined;
  const text = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (text.length < 3 || text.length > 80) return undefined;
  if (text === "none" || text === "n/a") return undefined;
  return text;
}

function attachScore(result: ReviewResult, record: Record<string, unknown> | null): ReviewResult {
  const score = readRankScore(record?.score);
  const visualGroup = visualGroupOf(record);
  if (score == null && !visualGroup) return result;
  return { ...result, ...(score != null ? { score } : {}), ...(visualGroup ? { visualGroup } : {}) };
}

/** One model reply. A truncated rejection is never turned into a keep. */
export function settleReview(text: string, context?: ReviewContext): ReviewResult {
  if (isParserMiss(text)) throw new QualityCheckError();
  const parsed = interpretReview(text, context);
  if (parsed?.verdict === "reject") return parsed;
  if (parsed?.verdict === "keep") return { ...parsed, defects: [] };
  if (verdictWasCut(text)) {
    throw new QualityCheckError();
  }
  throw new QualityCheckError();
}

async function nativeQaJpeg(jpeg: Buffer, maxEdge = QA_MAX_EDGE): Promise<Buffer> {
  return sharp(jpeg, { failOn: "warning" }).rotate().flatten({ background: "white" })
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 })
    .toBuffer();
}

type FocusBox = [number, number, number, number];
type CompactReview = {
  decision: "keep" | "reject" | "review";
  inconsistent?: boolean;
  reason: string;
  focus: FocusBox | null;
  textIssue: boolean;
  confirmsTextDefect: boolean;
  result: ReviewResult | null;
};

const TEXT_FEATURE = /\b(?:text|letterforms?|lettering|letters?|characters?|words?|typography|signage|inscriptions?|watermarks?)\b/i;
const TEXT_PROBLEM = /\b(?:illegible|unreadable|hard to read|cannot be read|too small|blurr\w*|out of focus|garbled|gibberish|jumbled|nonsense|malformed|deformed|fused|merged|watermarks?)\b/i;
const TEXT_EVIDENCE = {
  deformed_letters: /\b(?:deformed|distorted|malformed|fused|merged|overlapping)\b/i,
  garbled_words: /\b(?:garbled|gibberish|jumbled|nonsense|nonsensical)\b/i,
  watermark: /\bwatermarks?\b/i,
};

function isLocalFocus(focus: FocusBox | null): focus is FocusBox {
  return focus !== null && (focus[2] - focus[0]) * (focus[3] - focus[1]) < 800_000;
}

const DEFECT_MODULES: Record<string, string> = {
  anatomy: "anatomia", faces: "volti", animals: "animali", floating: "sospesi",
  integrity: "geometria", geometry: "geometria", perspective: "prospettiva",
  light: "luce", food: "cibo", clothes: "abiti", architecture: "architettura",
  vehicles: "veicoli", text: "testi", artifacts: "artefatti", framing: "inquadratura", theme: "tema",
  background: "coerenza",
};

/** Accept complete JSON despite harmless formatting; partial/contradictory replies cannot pass. */
export function parseCompactReview(text: string, archive = false): CompactReview | null {
  let record: Record<string, unknown> | null;
  try {
    const json = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
    const value = JSON.parse(json);
    record = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
  if (!record) return null;
  const candidate = record.decision ?? record.verdict ?? (typeof record.keep === "boolean" ? record.keep ? "keep" : "reject" : null);
  if (typeof candidate !== "string" || !["keep", "reject", "review"].includes(candidate.trim().toLowerCase())) return null;
  const decision = candidate.trim().toLowerCase() as CompactReview["decision"];
  const rawDefect = typeof record.defect === "string" ? record.defect.trim().toLowerCase() : "";
  if (!rawDefect) return null;
  const alias: Record<string, string> = { hands: "anatomy", hand: "anatomy", style: "style_mismatch", objects: "integrity" };
  const canonical = alias[rawDefect] ?? rawDefect;
  let defect = ["none", "style_mismatch", "people", "other", ...Object.keys(DEFECT_MODULES)].includes(canonical) ? canonical : "other";
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (!reason || isUnjudgedReason(reason)) return null;
  if (["integrity", "geometry", "artifacts", "other"].includes(defect) && TEXT_FEATURE.test(reason) && TEXT_PROBLEM.test(reason)) defect = "text";
  const raw = record.focus;
  const focus: FocusBox | null = Array.isArray(raw) && raw.length === 4 &&
    raw.every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1000) &&
    raw[2] > raw[0] && raw[3] > raw[1] ? raw as FocusBox : null;
  const textIssue = defect === "text";
  const confirmsTextDefect = textIssue && isLocalFocus(focus) &&
    Object.entries(TEXT_EVIDENCE).some(([key, evidence]) => record?.text_evidence === key && evidence.test(reason));
  const check = typeof record.physical_and_anatomical_check === "string" ? record.physical_and_anatomical_check : "";
  // A different clean sentence is not an error. Only a positively stated defect
  // contradicts a keep; ignore negated clauses such as "no extra fingers".
  const positiveReason = reason.replace(/\b(?:no|not|without)\b[^.!?;]*/gi, "");
  const contradictsKeep = /\b(extra|fused|melted|floating|deformed|broken|missing|six fingers|three hands|three arms)\b/i.test(positiveReason);
  const conflicts = typeof record.keep === "boolean" && decision !== "review" && record.keep !== (decision === "keep");
  const conflictingVerdict = typeof record.decision === "string" && typeof record.verdict === "string" && record.decision.trim().toLowerCase() !== record.verdict.trim().toLowerCase();
  if (decision === "review" || conflicts || conflictingVerdict || UNSURE.test(reason) || isDanglingReason(reason) ||
    (decision === "keep" && (defect !== "none" || !physicalCheckIsClear(check) || contradictsKeep)) ||
    (decision === "reject" && (defect === "none" || (archive && ["theme", "style_mismatch", "people"].includes(defect)) ||
      /^(?:no (?:visible )?(?:problem|defect|issue)s?(?: found| detected)?|(?:a )?(?:visible |quality )?(?:problem|defect|issue)(?: found| detected)?)\W*$/i.test(reason) || /cannot (?:confirm|verify)|uncertain|unclear whether/i.test(reason)))) {
    return { decision: "review", inconsistent: conflicts || conflictingVerdict ||
      (decision === "keep" && (defect !== "none" || contradictsKeep || !physicalCheckIsClear(check))) ||
      (decision === "reject" && defect === "none"), reason, focus, textIssue, confirmsTextDefect, result: null };
  }
  const cullModule = cullModuleById(DEFECT_MODULES[defect]);
  const result = attachScore(decision === "keep" ? { ...KEPT } : {
    verdict: "reject", reason: tidy(reason).replace(/[.!?]*$/, "."), namedDefect: defect,
    defects: cullModule ? [{ id: cullModule.id, title: cullModule.title, reason }] : [],
  }, record);
  return { decision, reason, focus, textIssue, confirmsTextDefect, result };
}

/** One optional crop, with margin; the full frame is always sent alongside it. */
async function detailCrop(jpeg: Buffer, focus: FocusBox | null): Promise<Buffer | null> {
  if (!focus) return null;
  const [y0, x0, y1, x1] = focus;
  const margin = 50;
  const left = Math.max(0, x0 - margin) / 1000;
  const top = Math.max(0, y0 - margin) / 1000;
  const right = Math.min(1000, x1 + margin) / 1000;
  const bottom = Math.min(1000, y1 + margin) / 1000;
  if ((right - left) * (bottom - top) > 0.8) return null;
  const oriented = await sharp(jpeg).rotate().toBuffer({ resolveWithObject: true });
  const x = Math.floor(left * oriented.info.width);
  const y = Math.floor(top * oriented.info.height);
  const width = Math.min(oriented.info.width - x, Math.ceil((right - left) * oriented.info.width));
  const height = Math.min(oriented.info.height - y, Math.ceil((bottom - top) * oriented.info.height));
  if (width < 16 || height < 16) return null;
  return sharp(oriented.data).extract({ left: x, top: y, width, height })
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
}

export async function reviewImage(
  jpeg: Buffer,
  brief: Brief | null,
  creativeInput?: Parameters<typeof parseCreative>[0],
  _scene?: string,
  signal?: AbortSignal,
  diagnostic?: (level: "WARN" | "ERROR", message: string) => void,
  onAccounting?: AccountingObserver,
  comparison?: LabProfile,
): Promise<ReviewResult> {
  if (comparison && !labEnabled()) throw new Error("Developer comparison is disabled.");
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  let carbonFailures = 0;
  let preview: Buffer;
  try {
    preview = await nativeQaJpeg(jpeg);
  } catch (error) {
    diagnostic?.("ERROR", `Image preparation failed: ${error instanceof Error ? error.message : "invalid image"}`);
    throw new QualityCheckError();
  }
  const creative: CreativeControls = parseCreative(creativeInput);
  const baseSubject = brief ? categorySubject(brief) : "";
  const themeEn = brief ? coreSubject(brief) || brief.themeEn?.trim() || brief.themeIt?.trim() || baseSubject : "";
  const judgeContext = { baseSubject, themeEn, notes: brief?.notes };
  const user = brief ? inspectorUserText({
    visualStyle: creative.visualStyle,
    background: creative.background,
    people: creative.people,
    baseSubject,
    themeEn,
    notes: brief.notes,
  }) : "Inspect this individual stock image for visible defects.";
  const content: Parameters<typeof chatText>[0]["user"] = [
    { type: "text" as const, text: user },
    {
      type: "image_url" as const,
      image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}`, detail: "high" as const },
    },
  ];
  const system = brief ? holisticInspectorPrompt(creative, judgeContext) : [
    "Inspect the entire individual stock image: anatomy, object geometry, physical support, perspective, reflections, light, text and technical artifacts.",
    "Photos, illustrations and renders are all valid. Respect intentional stylization. No theme, style, cast, background or series quota is requested.",
    "Judge the visible structure, not whether you can identify an object. Its edge-on view, optical foreshortening, natural blur, and parts hidden by hands, clothing or the frame do not prove it is malformed or missing a part. Text can naturally be small or blurred.",
    'Return JSON {"decision":"keep|reject|review","defect":"none|anatomy|faces|animals|floating|integrity|geometry|perspective|light|food|clothes|architecture|vehicles|text|artifacts|framing|other","reason":"short English sentence","focus":null}.',
    "Keep clean images. Reject only for an observed defect and describe it specifically. Give a tight focus box [y0,x0,y1,x1] in 0..1000 for rejected text, integrity or geometry, or when a localized detail needs review."
  ].join("\n");
  let doubt: CompactReview | null = null;
  let largerFrame: Buffer | null | undefined;
  let failure = QA_ERROR_REASON;
  // Visual follow-up is independent of the two technical attempts with the primary judge.
  while (carbonFailures < (comparison ? 2 : 3)) {
    const backup = carbonFailures === 2;
    const judge = backup ? BACKUP_CULL_JUDGE : ACTIVE_CULL_JUDGE;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    let followup: typeof content = content;
    const finalPass = backup || doubt !== null;
    const checkingText = doubt?.textIssue === true;
    if (finalPass) {
      const crop = doubt ? await detailCrop(jpeg, doubt.focus).catch(() => null) : null;
      if (checkingText && !crop && largerFrame === undefined) {
        largerFrame = await nativeQaJpeg(jpeg, QA_TEXT_EDGE).catch(() => null);
      }
      const fullFrame = checkingText && !crop && largerFrame
        ? { type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${largerFrame.toString("base64")}`, detail: "high" as const } }
        : content[1];
      followup = [
        content[0],
        fullFrame,
        { type: "text", text: doubt
            ? `Verify this possible defect independently: ${doubt.reason}. The first image is the FULL frame.${crop ? " The second image is a magnified detail of that frame. Interpret it in context." : " Recheck the entire scene."} Check for a normal view, occlusion, or natural blur that could explain the feature. Keep the image if the visible feature is normal and there are no other defects. Reject only for a specific visible defect. If this final inspection is still inconclusive, return review.`
          : "The previous quality-check request failed or returned invalid JSON. Inspect the full image and return the required compact JSON." },
        ...(checkingText ? [{ type: "text" as const, text: "If the writing is readable, stylized, or naturally blurred by depth of field, keep it unless there is another visible defect. An unfamiliar word, script, or font is not a defect. Reject for text only when you can locate deformed letters, clearly garbled words, or an actual watermark. For a text rejection give the full-frame focus box and text_evidence as deformed_letters, garbled_words, or watermark. If you still cannot tell, use review." }] : []),
        ...(crop ? [{ type: "image_url" as const, image_url: { url: `data:image/jpeg;base64,${crop.toString("base64")}`, detail: "high" as const } }] : []),
      ];
    }
    try {
      const text = await chatText({
        model: comparison?.model ?? judge.model,
        system: system + (finalPass ? "\nReturn review if the available evidence is still inconclusive." : ""),
        user: followup, temperature: comparison || !judge.supportsTemperature ? null : 0,
        requireModelParameters: Boolean(comparison),
        onAccounting,
        maxTokens: finalPass ? QA_DETAIL_TOKENS : QA_FIRST_TOKENS,
        reasoning: judge.supportsReasoning
          ? { effort: comparison?.effort ?? (finalPass ? "medium" : "low"), exclude: true }
          : undefined,
        timeoutMs: QA_ATTEMPT_MS,
        signal,
      });
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const reply = parseCompactReview(text, brief === null);
      const parsed = reply?.inconsistent ? null : reply;
      const namedDefect = parsed?.result?.namedDefect;
      const rejectsText = parsed?.result?.verdict === "reject" && parsed.textIssue;
      const confirmReject = !finalPass && parsed?.result?.verdict === "reject" &&
        (rejectsText || (brief === null && (namedDefect === "geometry" || namedDefect === "integrity")));
      const unconfirmedText = finalPass && rejectsText && (!checkingText || !parsed.confirmsTextDefect);
      if (finalPass && (parsed?.decision === "review" || unconfirmedText)) {
        failure = QA_DOUBT_REASON;
        break;
      }
      if (parsed?.result && !confirmReject) return { ...parsed.result, judgeModel: comparison?.model ?? judge.model };
      if (parsed) doubt = parsed;
      diagnostic?.("WARN", parsed ? "Checking an uncertain detail." : "Incomplete quality check response.");
      failure = QA_INVALID_REASON;
      if (parsed) continue;
    } catch (error) {
      if (isOpenRouterCreditError(error)) throw error;
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      failure = (error instanceof Error && /timeout|timed out/i.test(`${error.name} ${error.message}`))
        ? QA_TIMEOUT_REASON : QA_ERROR_REASON;
      const status = error instanceof Error ? error.message.match(/\b[45]\d\d\b/)?.[0] : undefined;
      diagnostic?.("WARN", status ? `${failure} (HTTP ${status})` : failure);
      // Invalid shared credentials and exhausted credit cannot be repaired by a model switch.
      if (/\b401\b|unauthorized|invalid.*key/i.test(error instanceof Error ? error.message : "")) break;
    }
    if (backup) break;
    carbonFailures += 1;
    if (!comparison || carbonFailures < 2) {
      diagnostic?.("WARN", carbonFailures === 2 ? "Trying the backup quality check." : "Retrying the quality check.");
    }
  }
  diagnostic?.("ERROR", failure);
  throw new QualityCheckError(failure);
}
