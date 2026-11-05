import sharp from "sharp";
import { foodMustStayFresh, FRESH_FOOD_LINE, parseCreative, type CreativeControls, type VisualStyle } from "./creative";
import type { Brief, CullDefect } from "./types";
import { chatTextFailover, extractJson, isOpenRouterCreditError } from "./openrouter";
import { cullChainFor, isNoPeople, PRIMARY_CULL_MODEL } from "./models";
import { categorySubject, coreSubject } from "./themes";
import { CLEAR_KEEP_REASON, isParserMiss } from "./cull-reason";
import { cullModuleById, type CullModule } from "./cull-checklist";

export type ReviewResult = {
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
const CUT_VERDICT = "The quality check was cut off before a verdict, so this image was not kept.";
const ROTTEN_FOOD = "The food looks rotten, spoiled, moldy, or unappetizingly decayed.";
const HAND_OR_PERSON = /\b(hand|hands|person|people|human|finger|fingers|palm|body)\b/i;

/** Do not shrink a generated frame below this edge. Larger files are fit inside it. */
export const QA_MAX_EDGE = 1536;

export const JUDGE_PRIMARY = PRIMARY_CULL_MODEL;
export const JUDGE_SECOND = "qwen/qwen3-vl-235b-a22b-instruct";
export const JUDGE_TIEBREAK = ["openai/gpt-5.4-mini", "openai/gpt-5.6-luna", "anthropic/claude-haiku-5.5"] as const;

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
  return `You are a senior Adobe Stock and Shutterstock inspector. Look at the picture the way a person does, and decide only after you have described it. Carefully inspect every visible hand, face, object, and utensil. Return JSON only, with keys in this exact order:
{"scene_inventory":"What subjects, objects, and surfaces are actually visible.","physical_and_anatomical_check":"nothing, or the specific impossibility or mismatch.","keep":false,"defect":"none"|"anatomy"|"floating"|"integrity"|"style_mismatch"|"people"|"theme"|"other","reason":"One complete English sentence (10-22 words).","score":0,"visual_group":"short-composition-tag"}
Write scene_inventory first, then physical_and_anatomical_check, and only then keep, defect, and reason. keep is true only when physical_and_anatomical_check found no impossibility and no mismatch. Perspective foreshortening, glass refraction, and a normal human pose are not impossibilities. If that check names a real impossibility or mismatch, keep must be false. Default to keep unless a human stock buyer would immediately spot a genuine AI defect.
reason is one complete English sentence of 10 to 22 words. Never stop mid-sentence.
You do not receive the generation scene. You receive only the requested topic, the visual style, and the people rule. Do not invent a scene prompt, and do not excuse a picture because a hidden prompt might have asked for it.

1. scene_inventory. First note the camera angle (eye-level, overhead / top-down flat-lay, or close-up) and what the subjects are doing. Then describe only what is in the frame: the subjects, the objects, and the surfaces they meet, including table edges, walls, floors, counters, and the background. Count the people. Say where every visible hand, arm, leg, and head sits. Name any liquid, flame, smoke, taut line, and readable text. Do not decide yet.
Perspective foreshortening and glass refraction are not defects. In an overhead / top-down shot, an open laptop screen viewed from above naturally looks like a thin tilted strip along the bottom edge of the keyboard. That is normal perspective foreshortening, not a backwards or incomplete laptop. Fingers seen through a colored glass bottle are normal optical refraction, not deformed fingers. A raised hand with the palm facing the camera naturally has the thumb on the outer side. Do not invent a left/right thumb-side error when a hand has five normal, well-formed fingers. Two people lying side by side with their inner arms resting next to each other is a normal pose.

2. physical_and_anatomical_check. Apply ordinary real-world laws to every element you just listed. Write "nothing" only when every law below holds. Otherwise name the break.
Anatomical ownership and structure. Every visible hand, arm, leg, or head must connect to one specific body. A person has two hands and two arms. A limb that connects to nobody, or an extra limb when that body already has its pair, is a defect. Fused, extra, or deformed fingers and impossible joints are defects. A hand holding a cup, handle, pan, utensil, or viewed from the side naturally shows only 3 or 4 visible fingers because the thumb or other fingers are occluded behind the object. Natural perspective occlusion with normal finger joints is a PERFECT hand — KEEP IT (keep: true). Do NOT reject a normal grip as "missing fingers". Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people. Only reject for people or anatomy when an unmistakable human body part or human hand is clearly visible. Reject a person with three arms or three hands, or a disembodied orphan hand on a desk when that person's two hands are already visible elsewhere. Clearly fused, melted, or extra fingers are defects. Five normal, well-formed fingers are not.
Support, boundaries, and gravity. For every object, find the surface under it and compare the object's base and center of mass with that surface's real edge. If the surface ends before the object ends, and the overhang has nothing under it, the object is unsupported. A brush, spoon, stick, or utensil touching an object only from above or the side does NOT support its weight. Legs, feet, and brackets must actually meet the surface below them. An object fixed to a vertical wall with no shelf or support that can hold it, or a support that stops in empty air, is unsupported. A bowl bolted directly to a wall, or a tray leg floating above the counter, is unsupported. An object hanging past a table edge over empty floor space is unsupported. A solid object with nothing under it and nobody holding it is floating. A bottle or other object floating in mid-air while the hand only holds the pulled-out dropper cap above it is floating.
Functional scene logic. Reject a person holding or looking at a desktop monitor whose screen faces the empty side of the desk away from them. Reject a laptop that is only a keyboard base with no screen lid attached at all. An open laptop seen from above, with the screen foreshortened into a thin strip, is complete and is a keep.
Equilibrium and tilt. An unheld rigid object cannot lean or tilt so that its center of mass falls outside its base of support unless a visible prop, hand, or brace is holding it up. Every object resting on the same surface must share one gravity and one perspective. A vessel lying on its side cannot behave as if it were upright.
Liquid physics and sealed containers. Liquid in a stationary, untouched vessel rests level with gravity. It does not splash, swirl, or climb the wall on its own, and it does not stay sideways in a tilted or lying vessel. Liquid cannot pour, spray, or pass through a closed cap, cork, lid, or solid wall. Liquid pouring from thin air, or spraying through a closed cork, has no source.
Causal origin and object geometry. A pour, stream, flame, smoke plume, or taut line must start at a real source in the right place: an open container, spout, wick, or anchor that is actually there and aimed at it. A phenomenon that begins in empty space, or from the outside of a closed vessel, has no source. Inspect cutlery, utensils, tools, and vessels from end to end. MUST REJECT any object with duplicated or mirrored functional ends or a missing handle: a fork with prongs or tines on both ends (two toothed ends and no handle), a spoon with bowls on both ends, a knife with blades on both ends, a brush or pen with tips on both ends, a balloon with two functional ends, or a cup or mug with malformed or merged double handles. Reject unreadable text or watermarks. An object that does not belong with the subject, and makes the picture about something else, is a mismatch.
Topic, medium, and people. A viewer who was told only the requested topic must be able to name that topic from the picture. An unusual or playful situation is acceptable when the topic is still what the picture is about. A picture that is really some other subject is a mismatch.
${styleLine}
${peopleLine}
${topicLine}
${foodLine}

3. keep, defect, and reason. Set these only after scene_inventory and physical_and_anatomical_check are written. Default to keep. Set "keep": true unless there is a genuine, unmistakable AI defect that a human stock buyer would immediately spot. A normal human pose is a keep. defect is "none" when keep is true. Otherwise use "anatomy", "floating", "integrity", "style_mismatch", "people", "theme", or "other". reason states the break in one complete English sentence of 10 to 22 words. score is an integer from 0 to 100 used only to rank clean images against each other. score never changes keep or reject. visual_group is a short lowercase tag of the pose, camera angle, and setting, such as "overhead-cocoa" or "doorway-evening". Two pictures with the same composition must share it. visual_group never changes keep or reject.`.replace(/\n{3,}/g, "\n").trim();
}

/** User text for the judge. Visual style, people, and the requested topic only. */
export function inspectorUserText(input: {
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
  const topic = requestedTopic(input);
  if (topic) lines.push(`Requested topic: ${topic}.`);
  const base = (input.baseSubject ?? "").trim();
  if (base) lines.push(`Category subject: ${base}.`);
  if (foodMustStayFresh(`${base} ${input.themeEn ?? ""} ${(input.notes ?? []).join(" ")}`)) {
    lines.push(`Food must look ${FRESH_FOOD_LINE}.`);
  }
  lines.push("Carefully inspect every visible hand, face, object, and utensil.");
  lines.push("Write scene_inventory, then physical_and_anatomical_check, then keep.");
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

function rawPeopleVerdict(text: string): PeopleVerdict | null {
  try {
    const parsed = extractJson(text) as { keep?: unknown; defect?: unknown; reason?: unknown };
    if (!parsed || typeof parsed !== "object") return null;
    const keep = parsed.keep === true || parsed.keep === "true";
    const rejected = parsed.keep === false || parsed.keep === "false";
    if (!keep && !rejected) return null;
    return {
      keep,
      defect: typeof parsed.defect === "string" ? parsed.defect : "",
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
    };
  } catch {
    return null;
  }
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
  const module = moduleForReason(reason);
  if (!module) return null;
  return { id: module.id, title: module.title, reason };
}

function defectsFromRecord(record: Record<string, unknown> | null, fallback: string): CullDefect[] {
  const raw = record?.defects ?? record?.difetti;
  if (!Array.isArray(raw)) return [];
  const found: CullDefect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const fields = item as Record<string, unknown>;
    const id = typeof fields.id === "string" ? fields.id.trim() : "";
    const module = cullModuleById(id);
    if (!module) continue;
    const written = typeof fields.reason === "string" ? fields.reason : fallback;
    if (UNSURE.test(written)) continue;
    const reason =
      (!isDanglingReason(written) ? plainCustomerReason(written) : null) ??
      englishDefect(written) ??
      (plainCustomerReason(fallback) ? fallback : null);
    if (!reason || isParserMiss(reason)) continue;
    found.push({ id: module.id, title: module.title, reason });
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
  const parsed = interpretReview(text, context);
  if (parsed?.verdict === "reject") return parsed;
  if (parsed?.verdict === "keep") return { ...parsed, defects: [] };
  if (verdictWasCut(text)) {
    return { verdict: "reject", reason: CUT_VERDICT, defects: [] };
  }
  return KEPT;
}

async function nativeQaJpeg(jpeg: Buffer): Promise<Buffer> {
  const meta = await sharp(jpeg, { failOn: "none" }).metadata();
  const long = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (long > 0 && long <= QA_MAX_EDGE && meta.format === "jpeg") return jpeg;
  const edge = qaEdge(long || QA_MAX_EDGE);
  return sharp(jpeg, { failOn: "none" })
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export async function reviewImage(
  jpeg: Buffer,
  brief: Brief,
  creativeInput?: Parameters<typeof parseCreative>[0],
  _scene?: string,
  signal?: AbortSignal,
): Promise<ReviewResult> {
  const preview = await nativeQaJpeg(jpeg);
  const creative: CreativeControls = parseCreative(creativeInput);
  const baseSubject = categorySubject(brief);
  const themeEn = coreSubject(brief) || brief.themeEn?.trim() || brief.themeIt?.trim() || baseSubject;
  const context: ReviewContext = { style: creative.visualStyle };
  const judgeContext = { baseSubject, themeEn, notes: brief.notes };
  const user = inspectorUserText({
    visualStyle: creative.visualStyle,
    people: creative.people,
    baseSubject,
    themeEn,
    notes: brief.notes,
  });
  const content = [
    { type: "text" as const, text: user },
    {
      type: "image_url" as const,
      image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}`, detail: "high" as const },
    },
  ];
  const system = holisticInspectorPrompt(creative, judgeContext);
  const ask = (model: string) =>
    chatTextFailover({
      models: [model],
      system,
      temperature: 0,
      maxTokens: 3500,
      reasoning: { effort: "high", exclude: true },
      timeoutMs: 90_000,
      user: content,
      signal,
    });

  // Gemini 4 Argon decides. The next model runs only when Argon errors or the reply is cut off.
  let cut = false;
  try {
    for (const model of cullChainFor(creative.people)) {
      try {
        const text = await ask(model);
        if (verdictWasCut(text)) {
          cut = true;
          continue;
        }
        return settleReview(text, context);
      } catch (error) {
        if (isOpenRouterCreditError(error)) throw error;
        if (error instanceof Error && error.name === "AbortError") throw error;
      }
    }
  } catch (error) {
    if (isOpenRouterCreditError(error)) throw error;
    if (error instanceof Error && error.name === "AbortError") throw error;
    return KEPT;
  }
  if (cut) return { verdict: "reject", reason: CUT_VERDICT, defects: [] };
  return KEPT;
}
