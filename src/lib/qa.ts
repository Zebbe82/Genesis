import sharp from "sharp";
import { foodMustStayFresh, FRESH_FOOD_LINE, parseCreative, type CreativeControls, type VisualStyle } from "./creative";
import type { Brief, CullDefect } from "./types";
import { chatTextFailover, extractJson, isOpenRouterCreditError } from "./openrouter";
import { isNoPeople } from "./models";
import { categorySubject } from "./themes";
import { CLEAR_KEEP_REASON, isParserMiss } from "./cull-reason";
import { cullModuleById, type CullModule } from "./cull-checklist";

export type ReviewResult = {
  verdict: "keep" | "reject";
  reason: string;
  defects: CullDefect[];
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

export const JUDGE_PRIMARY = "google/gemini-3.8-flash";
export const JUDGE_SECOND = "qwen/qwen3-vl-235b-a22b-instruct";
export const JUDGE_TIEBREAK = ["openai/gpt-5.4-mini", "openai/gpt-5.6-luna", "anthropic/claude-haiku-5.5"] as const;

const JUDGE_ONE = [JUDGE_PRIMARY, "openai/gpt-5.4-mini", "openai/gpt-5.6-luna", "anthropic/claude-haiku-5.5"] as const;
const JUDGE_TWO = [JUDGE_SECOND, "openai/gpt-5.6-luna", "anthropic/claude-haiku-5.5", JUDGE_PRIMARY] as const;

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

function categoryLine(context?: { baseSubject?: string; notes?: readonly string[] } | string): string {
  if (!context || typeof context === "string") return "";
  const subject = (context.baseSubject ?? "").trim();
  return subject ? `Category subject: ${subject}. The image must visibly depict this subject.` : "";
}

/** Prompt-blind inspector. A string argument is used only to decide the food rule and is never printed. */
export function holisticInspectorPrompt(
  creative: CreativeControls,
  context?: { baseSubject?: string; notes?: readonly string[] } | string,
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
    ? `5. Food freshness. Food, drinks, produce, and culinary scenes must look ${FRESH_FOOD_LINE}. If food looks rotten, moldy, spoiled, or unappetizingly decayed, MUST REJECT with "${ROTTEN_FOOD}"`
    : "";
  const subjectLine = categoryLine(context);
  return `You are a senior Adobe Stock and Shutterstock inspector. Carefully inspect every visible hand, face, object, and utensil. Return JSON only with keys in this order: {"keep": boolean, "defect": "none" | "anatomy" | "floating" | "integrity" | "style_mismatch" | "people" | "other", "reason": "One complete English sentence (10-22 words)."}
keep is true only when every rule below passes.
reason is one complete English sentence of 10 to 22 words. Never stop mid-sentence.
You do not receive the generation prompt. Do not invent one.

1. Whole-image visual and physical plausibility. Carefully inspect every visible hand, face, object, and utensil.
Human anatomy: mutated hands, warped faces, extra limbs, impossible joints. A hand holding a cup, handle, pan, utensil, or viewed from the side naturally shows only 3 or 4 visible fingers because the thumb or other fingers are occluded behind the object. Natural perspective occlusion with normal finger joints is a PERFECT hand — KEEP IT (keep: true). Do NOT reject a normal grip as "missing fingers". MUST REJECT true AI hand deformities: 6 or more fingers on one hand, two thumbs on one hand, fingers fused or melting into each other or into the object, backward-bending or broken joints, extra floating hands or limbs. Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people. Only reject for people or anatomy when an unmistakable human body part or human hand is clearly visible. Normal gloves or mittens with a coherent hand shape are NOT a defect when people are allowed.
Gravity and physical support: any solid object (cookie, cup, plate, tool, fruit, prop) floating in mid-air with nothing physically supporting its weight from underneath must be rejected. A brush, spoon, stick, or utensil touching an object only from above or the side does NOT support its weight. If there is no hand gripping it and no plate, table, or surface underneath it, even in front of a beard or clothing, it is floating and MUST be rejected.
Object integrity and text: objects melting or fusing into each other, tools or instruments with broken geometry, or unreadable gibberish pseudo-text or watermarks. Inspect cutlery, utensils, tools, and vessels from end to end. MUST REJECT any object with duplicated or mirrored functional ends or a missing handle: a fork with prongs or tines on both ends (two toothed ends and no handle), a spoon with bowls on both ends, a knife with blades on both ends, a brush or pen with tips on both ends, or a cup or mug with malformed or merged double handles.

2. Mandatory medium match (Visual Style).
${styleLine}

3. Mandatory people rule (People).
${peopleLine}
${subjectLine}

4. Respect quirky, creative, and ironic concepts.
Unconventional, humorous, ironic, or paradoxical concepts are 100% intentional commercial stock ideas. NEVER reject an image because its scenario is quirky or out of season — only judge visual and physical execution, medium match, and the people rule.
${foodLine}`.replace(/\n{3,}/g, "\n").trim();
}

/** User text for the judge. Visual style, people, and the short category only. */
export function inspectorUserText(input: {
  visualStyle: string;
  people: string;
  baseSubject?: string;
  notes?: readonly string[];
}): string {
  const style =
    input.visualStyle === "illustration" ? "illustration" : input.visualStyle === "render3d" ? "render3d" : "photo";
  const people = input.people === "none" || input.people === "no_people" ? "none" : "allowed";
  const lines = [`Requested Visual Style: ${style}.`, `Requested People rule: ${people}.`];
  const base = (input.baseSubject ?? "").trim();
  if (base) lines.push(`Category subject: ${base}.`);
  if (foodMustStayFresh(`${base} ${(input.notes ?? []).join(" ")}`)) {
    lines.push(`Food must look ${FRESH_FOOD_LINE}.`);
  }
  lines.push("Carefully inspect every visible hand, face, object, and utensil.");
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

/** A sentence a customer can read. Defect keywords become one clear English sentence. */
export function plainCustomerReason(raw: string): string | null {
  const text = tidy(raw);
  if (text.length < 8 || isParserMiss(text)) return null;
  const mapped = englishDefect(text);
  if (mapped) return mapped;
  if (ENGLISH_OR_FIELD.test(text) && !/\b(the|a|an|is|are|has|with)\b/i.test(text)) return null;
  if (!/\b(the|a|an|is|are|has|have|with|on|of|and|this|there)\b/i.test(text)) return null;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function englishDefect(raw: string): string | null {
  const text = raw.toLowerCase();
  if (/fuori tema|non riguarda|off-theme|unrelated to the theme|not about the theme/.test(text)) {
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
  if (/fuori tema|non riguarda|off-theme|unrelated|requested theme/.test(text)) return cullModuleById("tema");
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
    const reason = plainCustomerReason(written) ?? englishDefect(written) ?? (plainCustomerReason(fallback) ? fallback : null);
    if (!reason || isParserMiss(reason)) continue;
    found.push({ id: module.id, title: module.title, reason });
  }
  return found;
}

function decide(
  verdict: "keep" | "reject" | null,
  reason: string,
  fullText: string,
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
  const customer = plainCustomerReason(reason) ?? englishDefect(reason) ?? englishDefect(fullText);
  if (customer && !isDanglingReason(customer) && !isParserMiss(customer)) {
    return { verdict: "reject", reason: customer };
  }
  if (options?.schemaKeep || options?.defect || isDanglingReason(reason) || isDanglingReason(customer ?? "")) {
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

  const decided = decide(verdict, reason, source, {
    defect,
    style: context?.style,
    schemaKeep: fromKeep != null,
  });
  if (!decided) return null;
  if (decided.verdict !== "reject") return { ...decided, defects: [] };
  const listed = defectsFromRecord(record, decided.reason);
  const inferred = defectFromReason(decided.reason);
  return { ...decided, defects: listed.length > 0 ? listed : inferred ? [inferred] : [] };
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
): Promise<ReviewResult> {
  const preview = await nativeQaJpeg(jpeg);
  const creative: CreativeControls = parseCreative(creativeInput);
  const baseSubject = categorySubject(brief);
  const context: ReviewContext = { style: creative.visualStyle };
  const judgeContext = { baseSubject, notes: brief.notes };
  const user = inspectorUserText({
    visualStyle: creative.visualStyle,
    people: creative.people,
    baseSubject,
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
      maxTokens: 2500,
      reasoning: { effort: "medium", exclude: true },
      timeoutMs: 60_000,
      user: content,
    });

  const vote = async (models: readonly string[]): Promise<ReviewResult | "cut" | null> => {
    let cut = "";
    for (const model of models) {
      try {
        const text = await ask(model);
        if (verdictWasCut(text)) {
          cut = text;
          continue;
        }
        return settleReview(text, context);
      } catch (error) {
        if (isOpenRouterCreditError(error)) throw error;
      }
    }
    return cut ? "cut" : null;
  };

  const verdictOf = (result: ReviewResult | "cut" | null): "keep" | "reject" | null => {
    if (!result || result === "cut") return null;
    return result.verdict;
  };

  try {
    const [left, right] = await Promise.all([vote(JUDGE_ONE), vote(JUDGE_TWO)]);
    const first = verdictOf(left);
    const second = verdictOf(right);
    if (first && second) {
      if (first === second) return first === "keep" ? (left as ReviewResult) : (left as ReviewResult);
      const third = await vote(JUDGE_TIEBREAK);
      const tie = verdictOf(third);
      if (tie) {
        const winner = juryVerdict(first, second, tie);
        const pool = [left, right, third].filter((item): item is ReviewResult => Boolean(item) && item !== "cut");
        return pool.find((item) => item.verdict === winner) ?? (winner === "keep" ? KEPT : pool[0] ?? KEPT);
      }
      return KEPT;
    }
    if (left && left !== "cut") return left;
    if (right && right !== "cut") return right;
    if (left === "cut" || right === "cut") return { verdict: "reject", reason: CUT_VERDICT, defects: [] };
  } catch (error) {
    if (isOpenRouterCreditError(error)) throw error;
    return KEPT;
  }
  return KEPT;
}
